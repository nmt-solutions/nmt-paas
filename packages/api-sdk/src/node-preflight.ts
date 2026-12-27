import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import axios from "axios";
import { nodeCommand, workloadPost } from "./node-request.js";

export { checkSourceBroker, checkWorkloadTunnel } from "./node-request.js";

const uuid = Schema.String.check(Schema.isUUID());
const hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const size = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const strict = { onExcessProperty: "error" } as const;

const Scope = Schema.Struct({
  nodeId: uuid,
  hostId: hex,
  ownerId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  challenge: uuid,
  action: Schema.Literals(["enroll", "check"]),
});
type Scope = typeof Scope.Type;

const Receipt = Schema.Struct({
  report: Schema.String.check(Schema.isMaxLength(4096)),
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/)),
});

const Evidence = Schema.Struct({
  ubuntu: Schema.String,
  kernel: Schema.String,
  architecture: Schema.String,
  cgroupV2: Schema.Boolean,
  kvm: Schema.Boolean,
  runtime: Schema.Boolean,
  stack: Schema.String,
  bundleDigest: hex,
  storage: Schema.Boolean,
  network: Schema.Boolean,
  cpuMillicores: size,
  memoryBytes: size,
  memoryAvailableBytes: size,
  diskBytes: size,
  diskAvailableBytes: size,
});
export type NodeEvidence = typeof Evidence.Type;
const Report = Schema.fromJsonString(
  Schema.Struct({ scope: Scope, evidence: Evidence }),
);

// Verify the original bytes again when reading the durable receipt. A listener
// with only the management verification key cannot advertise capacity.
export const verifyPreflight = Effect.fnUntraced(
  function* (expected: Scope, publicKey: string, input: unknown) {
    const receipt = yield* Schema.decodeUnknownEffect(Receipt)(input, strict);
    const pin = yield* Schema.decodeUnknownEffect(hex)(publicKey);
    const valid = yield* Effect.try(() => {
      const key = createPublicKey({
        format: "jwk",
        key: {
          kty: "OKP",
          crv: "Ed25519",
          x: Buffer.from(pin, "hex").toString("base64url"),
        },
      });
      return verify(
        null,
        Buffer.from("nmt-preflight-v1\n" + receipt.report),
        key,
        Buffer.from(receipt.signature, "base64url"),
      );
    });
    if (!valid) return null;
    const { scope, evidence } = yield* Schema.decodeUnknownEffect(Report)(
      receipt.report,
      strict,
    );
    if (!isDeepStrictEqual(scope, expected)) return null;
    return { receipt, evidence };
  },
  Effect.catch(() => Effect.succeed(null)),
);

export const requestPreflight = Effect.fn("requestPreflight")(
  function* (input: Scope, publicKey: string, approvedEndpoint?: string) {
    const scope = yield* Schema.decodeUnknownEffect(Scope)(input, strict);
    const response = yield* nodeCommand(async (signal) =>
      axios.request<unknown>({
        ...(await workloadPost(
          "/node/preflight",
          scope,
          publicKey,
          signal,
          approvedEndpoint,
        )),
        signal,
        maxContentLength: 8192,
      }),
    );
    if (response.status !== 200) return null;
    const result = yield* verifyPreflight(scope, publicKey, response.data);
    return result?.receipt ?? null;
  },
  Effect.catch(() => Effect.succeed(null)),
);
