import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import axios from "axios";
import { nodePost } from "./node-request.js";

const uuid = Schema.String.check(Schema.isUUID());
const hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const owner = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const strict = { onExcessProperty: "error" } as const;

const Command = Schema.Struct({
  action: Schema.Literals(["start", "inspect", "stop", "heartbeat", "renew"]),
  operationId: uuid,
  nodeId: uuid,
  operatorId: owner,
  hostId: hex,
  bundleDigest: hex,
  ownerId: owner,
  projectId: positive,
  serviceId: uuid,
  environmentId: uuid,
  requestId: uuid,
  workload: Schema.Literals([
    "frontend",
    "backend",
    "task-attempt",
    "customer-hook-attempt",
    "build",
  ]),
  executionId: uuid,
  volumeId: uuid,
  generation: positive,
  sequence: positive,
  leaseIssuedAt: positive,
  leaseExpiresAt: positive,
  issuedAt: positive,
  expiresAt: positive,
  cpuMillicores: positive,
  memoryBytes: positive,
  storageBytes: positive,
  hostCpuMillicores: positive,
  hostMemoryBytes: positive,
  filesystemBytes: positive,
  maxPids: positive,
  maxOpenFiles: positive,
  logRate: positive,
  logBytes: positive,
});
export type ExecutionCommand = typeof Command.Type;

const Receipt = Schema.Struct({
  report: Schema.String.check(Schema.isMaxLength(4096)),
  signature: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/)),
});
const Observation = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("running"),
    bootId: uuid,
    credentialId: hex,
  }),
  Schema.Struct({
    state: Schema.Literals(["failed", "stopped"]),
    cleaned: Schema.Literal(true),
  }),
]);
const Report = Schema.fromJsonString(
  Schema.Struct({ scope: Command, observation: Observation }),
);

// Only an authenticated, exact-scope cleanup receipt can release a hold.
// A timeout or denial tells us nothing about an earlier start.
export const requestExecutionProof = Effect.fn("requestExecutionProof")(
  function* (input: ExecutionCommand, publicKey: string) {
    const scope = yield* Schema.decodeUnknownEffect(Command)(input, strict);
    if (
      scope.leaseIssuedAt < scope.issuedAt ||
      scope.leaseIssuedAt >= scope.expiresAt ||
      scope.leaseExpiresAt !== scope.leaseIssuedAt + 300_000 ||
      (scope.action === "start" &&
        (scope.sequence !== 1 || scope.leaseIssuedAt !== scope.issuedAt))
    )
      return null;
    const identities = [
      scope.executionId,
      scope.volumeId,
      scope.operationId,
      scope.requestId,
      scope.nodeId,
      scope.environmentId,
      scope.serviceId,
    ];
    if (new Set(identities).size !== identities.length) return null;
    const pin = yield* Schema.decodeUnknownEffect(hex)(publicKey);
    const response = yield* Effect.tryPromise(async (signal) =>
      axios.request<unknown>({
        ...(await nodePost("/node/executions", scope)),
        signal,
        maxContentLength: 8192,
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
          x: Buffer.from(pin, "hex").toString("base64url"),
        },
      });
      return verify(
        null,
        Buffer.from("nmt-execution-v1\n" + receipt.report),
        key,
        Buffer.from(receipt.signature, "base64url"),
      );
    });
    if (!valid) return null;
    const report = yield* Schema.decodeUnknownEffect(Report)(
      receipt.report,
      strict,
    );
    if (!isDeepStrictEqual(report.scope, scope)) return null;
    return { observation: report.observation, receipt };
  },
  Effect.catch(() => Effect.succeed(null)),
);

export const requestExecution = Effect.fnUntraced(function* (
  input: ExecutionCommand,
  publicKey: string,
) {
  const proof = yield* requestExecutionProof(input, publicKey);
  return proof?.observation ?? null;
});
