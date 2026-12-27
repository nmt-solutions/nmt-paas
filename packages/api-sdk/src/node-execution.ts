import { createHash, createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import axios from "axios";
import { contextPost, nodeCommand, workloadPost } from "./node-request.js";

const uuid = Schema.String.check(Schema.isUUID());
const hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const positive = Schema.Int.check(Schema.isGreaterThan(0));
const owner = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const strict = { onExcessProperty: "error" } as const;
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const signature = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/));
const Release = Schema.Struct({
  id: uuid,
  repoId: positive,
  commit: Schema.String.check(Schema.isPattern(/^(?!0{40})[a-f0-9]{40}$/)),
  sourceDigest: hex,
  archiveLimit: positive,
  unpackedLimit: positive,
  image: Schema.optionalKey(digest),
  slot: Schema.optionalKey(Schema.Literals(["a", "b"])),
  port: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  ),
});
const Publication = Schema.Struct({
  image: digest,
  bytes: positive,
  unpacked: positive,
  signature,
});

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
    "database",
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
  taskGraceUntil: Schema.optionalKey(positive),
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
  release: Schema.optionalKey(Release),
  postgres: Schema.optionalKey(
    Schema.Struct({
      // The wire format also covers earlier retained writers. Admission
      // independently checks the exact reviewed version and image pair.
      version: Schema.String.check(Schema.isPattern(/^18\.[0-6]$/)),
      image: digest,
      initialize: Schema.Boolean,
      protectedBytes: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(2_147_483_648),
      ),
    }),
  ),
});
export type ExecutionCommand = typeof Command.Type;
export const decodeExecution = Schema.decodeUnknownSync(Command, strict);

// Persist the exact initial grant even as control operations change the
// sequence and lease. Schema decoding gives both peers the same field order.
export function buildGrant(command: ExecutionCommand) {
  return createHash("sha256")
    .update(JSON.stringify(decodeExecution(command)))
    .digest("hex");
}

export const BuildContext = Schema.Struct({
  ownerId: owner,
  projectId: positive,
  environmentId: uuid,
  serviceId: uuid,
  release: Release,
  installationId: positive,
  rootDirectory: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  nodeVersion: Schema.optionalKey(
    Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  ),
  installCommand: Schema.String.check(Schema.isMaxLength(1024)),
  buildCommand: Schema.String.check(Schema.isMaxLength(1024)),
  startCommand: Schema.String.check(Schema.isMaxLength(1024)),
  challenge: uuid,
});

export function publicationMessage(
  scope: ExecutionCommand,
  { image, bytes, unpacked }: Omit<typeof Publication.Type, "signature">,
) {
  const release = scope.release!;
  return JSON.stringify([
    "nmt-publication-v1",
    scope.ownerId,
    scope.projectId,
    scope.environmentId,
    scope.serviceId,
    release.id,
    release.repoId,
    release.commit,
    release.sourceDigest,
    scope.executionId,
    scope.generation,
    image,
    bytes,
    unpacked,
  ]);
}

// The private gateway terminates this route at management's source broker,
// separately from the node listener. It receives no GitHub credential.
export const prepareBuildContext = Effect.fn("prepareBuildContext")(
  function* (
    request: Omit<typeof BuildContext.Type, "challenge">,
    sourceKey: string,
  ) {
    const pin = yield* Schema.decodeUnknownEffect(hex)(sourceKey);
    const challenge = crypto.randomUUID();
    const body = yield* Schema.decodeUnknownEffect(BuildContext)(
      { ...request, challenge },
      strict,
    );
    const response = yield* nodeCommand(async (signal) =>
      axios.request<unknown>({
        ...(await contextPost(body, signal)),
        signal,
        maxContentLength: 1024,
      }),
    );
    const proof = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ signature }),
    )(response.data, strict);
    return (
      response.status === 200 &&
      (yield* Effect.try(() =>
        verify(
          null,
          Buffer.from("nmt-build-context-v1\n" + JSON.stringify(body)),
          createPublicKey({
            format: "jwk",
            key: {
              kty: "OKP",
              crv: "Ed25519",
              x: Buffer.from(pin, "hex").toString("base64url"),
            },
          }),
          Buffer.from(proof.signature, "base64url"),
        ),
      ))
    );
  },
  Effect.catch(() => Effect.succeed(false)),
);

const Receipt = Schema.Struct({
  report: Schema.String.check(Schema.isMaxLength(4096)),
  signature,
});
const runningMs = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
);
const Observation = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("running"),
    runningMs,
    bootId: uuid,
    credentialId: hex,
    stage: Schema.optionalKey(
      Schema.Literals([
        "solving",
        "exporting",
        "publishing",
        "starting",
        "ready",
      ]),
    ),
    image: Schema.optionalKey(digest),
    postgresQuota: Schema.optionalKey(
      Schema.Struct({ projectBytes: positive, volumeBytes: positive }),
    ),
  }),
  Schema.Struct({
    state: Schema.Literals(["failed", "stopped"]),
    cleaned: Schema.Literal(true),
    retainedVolumeId: Schema.optionalKey(uuid),
    runningMs,
    publication: Schema.optionalKey(Publication),
  }),
]);
const Report = Schema.fromJsonString(
  Schema.Struct({ scope: Command, observation: Observation }),
);

// Recheck a saved receipt without issuing another command to the node.
// Callers must still compare the complete scope and expected observation.
export function authenticatedExecutionReport(
  input: unknown,
  publicKey: string,
) {
  try {
    const receipt = Schema.decodeUnknownSync(Receipt, strict)(input);
    const pin = Schema.decodeUnknownSync(hex)(publicKey);
    const key = createPublicKey({
      format: "jwk",
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: Buffer.from(pin, "hex").toString("base64url"),
      },
    });
    if (
      !verify(
        null,
        Buffer.from("nmt-execution-v1\n" + receipt.report),
        key,
        Buffer.from(receipt.signature, "base64url"),
      )
    )
      return null;
    return Schema.decodeUnknownSync(Report, strict)(receipt.report);
  } catch {
    return null;
  }
}

export function isTaskWorkload(workload: string) {
  return workload === "task-attempt" || workload === "customer-hook-attempt";
}

// Only an authenticated, exact-scope cleanup receipt can release a hold.
// A timeout or denial tells us nothing about an earlier start.
export const requestExecutionProof = Effect.fn("requestExecutionProof")(
  function* (
    input: ExecutionCommand,
    publicKey: string,
    publisherKey?: string,
  ) {
    const scope = yield* Schema.decodeUnknownEffect(Command)(input, strict);
    const payload = scope.release;
    if (
      (scope.workload === "database") !== !!scope.postgres ||
      (scope.postgres && payload)
    )
      return null;
    const task = isTaskWorkload(scope.workload) && !!payload;
    if (
      scope.taskGraceUntil !== undefined &&
      (!task ||
        scope.action !== "stop" ||
        scope.taskGraceUntil < scope.issuedAt ||
        scope.taskGraceUntil > Math.min(scope.expiresAt, scope.leaseExpiresAt))
    )
      return null;
    const serviceImage = scope.postgres?.image ?? payload?.image;
    if (
      payload &&
      (scope.workload === "build"
        ? payload.image !== undefined ||
          payload.slot !== undefined ||
          payload.port !== undefined ||
          payload.id !== scope.requestId
        : task
          ? !payload.image ||
            payload.port !== undefined ||
            payload.slot !== undefined ||
            payload.id === scope.requestId
          : !payload.image ||
            (scope.action === "start" && !payload.slot) ||
            payload.port === undefined ||
            payload.id === scope.requestId ||
            (scope.workload !== "frontend" && scope.workload !== "backend"))
    )
      return null;
    const initialService =
      payload?.slot && scope.leaseIssuedAt === scope.issuedAt;
    if (
      scope.leaseIssuedAt < scope.issuedAt ||
      scope.leaseIssuedAt >= scope.expiresAt ||
      scope.leaseExpiresAt !==
        scope.leaseIssuedAt + (initialService ? 180_000 : 300_000) ||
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
    const response = yield* nodeCommand(async (signal) =>
      axios.request<unknown>({
        ...(await workloadPost("/node/executions", scope, publicKey, signal)),
        ...(scope.action === "stop" && serviceImage
          ? { timeout: scope.postgres ? 90_000 : 60_000 }
          : {}),
        signal,
        maxContentLength: 8192,
      }),
    );
    if (response.status !== 200) return null;
    const receipt = yield* Schema.decodeUnknownEffect(Receipt)(
      response.data,
      strict,
    );
    const report = authenticatedExecutionReport(receipt, pin);
    if (!report) return null;
    if (!isDeepStrictEqual(report.scope, scope)) return null;
    const result = report.observation;
    if (scope.postgres || payload) {
      const limit =
        Math.min(scope.expiresAt, scope.leaseExpiresAt) - scope.issuedAt;
      if (result.runningMs === undefined || result.runningMs > limit)
        return null;
    } else if (result.runningMs !== undefined) {
      return null;
    }
    if (result.state !== "running") {
      const retained = serviceImage && !task ? scope.volumeId : undefined;
      if (result.retainedVolumeId !== retained) return null;
    }
    if (result.state === "running") {
      if (result.image !== serviceImage) return null;
      const quota = result.postgresQuota;
      if (scope.postgres) {
        const pages = Math.ceil(scope.storageBytes / 8192);
        // The other half of the filesystem allowance backs execution scratch.
        const volumeBudget =
          scope.storageBytes +
          scope.postgres.protectedBytes +
          Math.floor(scope.filesystemBytes / 2);
        if (
          !quota ||
          quota.projectBytes < pages * 8192 ||
          quota.projectBytes % 4096 !== 0 ||
          quota.volumeBytes % 4096 !== 0 ||
          quota.volumeBytes > volumeBudget ||
          quota.volumeBytes - quota.projectBytes < scope.postgres.protectedBytes
        )
          return null;
      } else if (quota) return null;
      if (serviceImage) {
        if (result.stage !== "ready" && (task || result.stage !== "starting"))
          return null;
      } else if (payload) {
        if (
          !result.stage ||
          !["solving", "exporting", "publishing"].includes(result.stage)
        )
          return null;
      } else if (result.stage) return null;
    }
    if (result.state !== "running" && result.publication) {
      const release = scope.release;
      const { image, bytes, unpacked, signature } = result.publication;
      if (
        !release ||
        scope.workload !== "build" ||
        release.id !== scope.requestId ||
        result.state !== "stopped" ||
        scope.action === "stop" ||
        bytes > release.archiveLimit ||
        unpacked > release.unpackedLimit ||
        publisherKey === pin
      )
        return null;

      // A node receipt alone is never authority to serve exported bytes.
      const publisher = yield* Schema.decodeUnknownEffect(hex)(publisherKey);
      const payload = publicationMessage(scope, { image, bytes, unpacked });
      const published = yield* Effect.try(() =>
        verify(
          null,
          Buffer.from(payload),
          createPublicKey({
            format: "jwk",
            key: {
              kty: "OKP",
              crv: "Ed25519",
              x: Buffer.from(publisher, "hex").toString("base64url"),
            },
          }),
          Buffer.from(signature, "base64url"),
        ),
      );
      if (!published) return null;
    }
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

// The signed control receipt contains no payload or secret. Transfer bytes
// only over the private tunnel after verifying the task VM's signed identity.
export const taskExchange = Effect.fn("taskExchange")(function* (
  guest: {
    command: ExecutionCommand;
    bootId: string;
    credentialId: string;
    publicKey: string;
  },
  assignment?: unknown,
) {
  const scope = yield* Schema.decodeUnknownEffect(Command)(
    guest.command,
    strict,
  );
  const bootId = yield* Schema.decodeUnknownEffect(uuid)(guest.bootId);
  const credentialId = yield* Schema.decodeUnknownEffect(hex)(
    guest.credentialId,
  );
  const invalid = new Error("Task channel unavailable");
  if (
    !isTaskWorkload(scope.workload) ||
    !scope.release?.image ||
    scope.release.port ||
    scope.release.slot ||
    scope.action === "stop" ||
    (assignment !== undefined) !== (scope.action === "start")
  )
    return yield* Effect.fail(invalid);
  const response = yield* nodeCommand(async (signal) =>
    axios.request<Buffer>({
      ...(await workloadPost(
        "/node/tasks",
        {
          scope,
          bootId,
          credentialId,
          ...(assignment !== undefined && {
            assignment: Buffer.from(JSON.stringify(assignment)).toString(
              "base64",
            ),
          }),
        },
        guest.publicKey,
        signal,
      )),
      signal,
      responseType: "arraybuffer",
      // Base64 assignment with a 4 MB input and 1 MB checkpoint.
      maxBodyLength: 6900000,
      // One credential, an optional output summary and the Pro result.
      maxContentLength: 65 + 16 + 16000000,
    }),
  ).pipe(Effect.mapError(() => invalid));
  if (response.status === 204) return;
  if (response.status !== 200) return yield* Effect.fail(invalid);
  return yield* Effect.try(() =>
    new TextDecoder("utf-8", { fatal: true }).decode(response.data),
  );
});
