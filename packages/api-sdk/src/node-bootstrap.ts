import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import axios from "axios";
import {
  nodeCommand,
  bootstrapConnection,
  bootstrapPost,
} from "./node-request.js";

const uuid = Schema.String.check(Schema.isUUID());
const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const strict = { onExcessProperty: "error" } as const;
const Scope = Schema.Struct({
  operationId: uuid,
  poolId: uuid,
  nodeId: uuid,
  hostId: digest,
  ownerId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  bundleDigest: digest,
  template: Schema.Literal("existing-linux-v1"),
  action: Schema.Literals(["inspect", "prepare", "cleanup"]),
  challenge: uuid,
});
const Receipt = Schema.Struct({
  report: Schema.String.check(Schema.isMaxLength(2048)),
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/)),
});
const Report = Schema.fromJsonString(
  Schema.Struct({
    scope: Scope,
    state: Schema.Literals(["absent", "prepared", "cleaned"]),
  }),
);

export function hasBootstrapRoute(publicKey: string, endpoint: string) {
  try {
    bootstrapConnection(publicKey, endpoint);
    return true;
  } catch {
    return false;
  }
}

// The receipt binds a fresh inspection to the whole approved template.
// A transport error or malformed report never proves absence.
export const exchangeBootstrap = Effect.fn("exchangeBootstrap")(
  function* (input: typeof Scope.Type, publicKey: string, endpoint: string) {
    const scope = yield* Schema.decodeUnknownEffect(Scope)(input, strict);
    const response = yield* nodeCommand(async (signal) =>
      axios.request<unknown>({
        ...(await bootstrapPost(scope, publicKey, endpoint, signal)),
        signal,
        maxContentLength: 4096,
      }),
    );
    if (response.status !== 200) return null;
    const receipt = yield* Schema.decodeUnknownEffect(Receipt)(
      response.data,
      strict,
    );
    const valid = yield* Effect.try(() => {
      const key = createPublicKey({
        format: "jwk",
        key: {
          kty: "OKP",
          crv: "Ed25519",
          x: Buffer.from(publicKey, "hex").toString("base64url"),
        },
      });
      return verify(
        null,
        Buffer.from("nmt-bootstrap-v1\n" + receipt.report),
        key,
        Buffer.from(receipt.signature, "base64url"),
      );
    });
    if (!valid) return null;
    const report = yield* Schema.decodeUnknownEffect(Report)(
      receipt.report,
      strict,
    );
    return isDeepStrictEqual(scope, report.scope) ? report.state : null;
  },
  Effect.catch(() => Effect.succeed(null)),
);
