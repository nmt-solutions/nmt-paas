import "server-only";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
  WorkloadNodes as nodes,
  type Execution,
} from "@repo/database/schema";
import {
  requestExecution,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { lockAccountPlan } from "./account";
import { hardwareChoices, platformHardware } from "./hardware-profiles";
import { fresh } from "./node-enrollment";
import { planTerms } from "./platform-catalog";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectUnavailable,
} from "./project-definitions";
import { assessCapacity, CancelRequest, utcMonth } from "./resource-starts";
import { RuntimeEvidence, SizeUnavailable, workload } from "./service-hardware";

export const ExecutionRequest = Schema.Struct({
  ...CancelRequest.fields,
  action: Schema.Literals(["start", "inspect", "stop"]),
});
type Input = typeof ExecutionRequest.Type;
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;

async function authorize(
  tx: Transaction,
  ownerId: string,
  input: Input,
  build: boolean,
) {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const project = await lockProject(tx, ownerId, input.projectId);
  const account = await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, input.serviceId),
        eq(ProjectServices.projectId, project.id),
        eq(ProjectServices.createdBy, ownerId),
      ),
    )
    .for("update");
  if (!service || (input.hook && (build || service.kind !== "job")))
    throw new ProjectUnavailable();
  const key = and(
    eq(starts.ownerId, ownerId),
    eq(starts.requestId, input.requestId),
    eq(starts.serviceId, service.id),
    eq(starts.projectId, project.id),
    eq(starts.environmentId, project.environmentId),
    eq(starts.workload, build ? "build" : workload(service.kind, input.hook)),
  );
  const [request] = await tx.select().from(starts).where(key).for("update");
  if (!request) throw new ProjectUnavailable();
  return { account, service, key, request };
}

// Commit the quarantine and the exact operation before any grant leaves management.
// A crashed caller can inspect or stop this identity, never issue another start.
async function claim(
  tx: Transaction,
  ownerId: string,
  input: Input,
  build: boolean,
  evidence: unknown,
) {
  const { account, service, key, request } = await authorize(
    tx,
    ownerId,
    input,
    build,
  );
  const { workload, hardware, allocation, nodeId } = request;
  if (
    !nodeId ||
    !allocation ||
    workload === "database" ||
    workload === "maintenance"
  )
    throw new ProjectUnavailable();
  const terms = planTerms(request.plan);
  const operationId = randomUUID();
  let execution: Execution;
  let guard;
  if (input.action === "start") {
    if (
      request.state !== "reserved" ||
      request.execution ||
      account.plan !== request.plan
    )
      throw new SizeUnavailable();
    const saved = input.hook ? service.hookHardware : service.hardware;
    const eligible = build
      ? platformHardware(terms, service.kind, "build", evidence)
      : hardwareChoices(terms, service.kind, evidence, input.hook).find(
          (item) => isDeepStrictEqual(item, saved),
        );
    if (!isDeepStrictEqual(eligible, hardware)) throw new SizeUnavailable();
    const capacity = await assessCapacity(tx, request, evidence);
    if (
      typeof capacity === "string" ||
      !capacity.storageVerified ||
      capacity.node.id !== nodeId ||
      !isDeepStrictEqual(capacity.allocation, allocation)
    )
      throw new SizeUnavailable();

    // These checks run only a trusted diagnostic, never customer code. Bound
    // the entire session including boot, and hold its maximum compute budget.
    const duration =
      Math.min(
        120,
        workload === "customer-hook-attempt" ? terms.maxHookSeconds : 120,
      ) * 1000;
    const held = capacity.heldByOwner.reduce(
      (sum, item) => sum + budget(item),
      0,
    );
    if (held + hardware.milliCu * duration > capacity.remaining)
      throw new SizeUnavailable();
    const [clock] = await tx
      .select({
        now: sql<number>`floor(extract(epoch from clock_timestamp())*1000)::bigint`.mapWith(
          Number,
        ),
      })
      .from(starts)
      .where(key);
    if (!clock) throw new DefinitionUnavailable();
    execution = {
      operationId,
      executionId: randomUUID(),
      volumeId: randomUUID(),
      issuedAt: clock.now,
      expiresAt: clock.now + duration,
      state: "unknown",
    };
    guard = and(
      eq(utcMonth, capacity.month),
      sql`to_timestamp(${execution.expiresAt}::double precision/1000) < (date_trunc('month',clock_timestamp() at time zone 'UTC') + interval '1 month') at time zone 'UTC'`,
      sql`exists(select 1 from ${nodes} where ${nodes.id}=${nodeId} and ${fresh})`,
    );
  } else {
    if (request.state !== "recovery" || !request.execution)
      throw new ProjectUnavailable();
    execution = { ...request.execution, operationId, state: "unknown" };
  }
  const [node] = await tx
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), isNull(nodes.revokedAt)))
    .for("update");
  if (!node?.enrolledAt) throw new ProjectUnavailable();
  const [claimed] = await tx
    .update(starts)
    .set({ state: "recovery", execution, nodeRevision: node.revision })
    .where(and(key, guard))
    .returning();
  if (!claimed) throw new SizeUnavailable();
  const command: ExecutionCommand = {
    operationId,
    action: input.action,
    ownerId,
    projectId: request.projectId,
    serviceId: request.serviceId,
    environmentId: request.environmentId,
    requestId: request.requestId,
    workload,
    nodeId,
    operatorId: node.ownerId,
    hostId: node.hostId,
    bundleDigest: node.bundleDigest,
    executionId: execution.executionId,
    volumeId: execution.volumeId,
    issuedAt: execution.issuedAt,
    expiresAt: execution.expiresAt,
    cpuMillicores: hardware.cpuMillicores,
    memoryBytes: hardware.memoryBytes,
    storageBytes: hardware.storageBytes,
    hostCpuMillicores: allocation.cpuMillicores,
    hostMemoryBytes: allocation.memoryBytes,
    filesystemBytes: allocation.filesystemBytes,
    maxPids: terms.maxPids,
    maxOpenFiles: terms.maxOpenFiles,
    logRate: terms.maxLogBytesPerSecondPerExecution,
    logBytes: terms.maxLogBytesPerExecution,
  };
  return { command, publicKey: node.publicKey };
}

function budget(item: Start) {
  const run = item.execution;
  return run ? item.hardware.milliCu * (run.expiresAt - run.issuedAt) : 0;
}

function transaction<A>(apply: (tx: Transaction) => Promise<A>) {
  return Effect.tryPromise({
    try: () => database.transaction(apply),
    catch: (cause) =>
      cause instanceof ProjectUnavailable || cause instanceof SizeUnavailable
        ? cause
        : new DefinitionUnavailable(),
  });
}

const execute = Effect.fn("execute")(function* (
  ownerId: string,
  input: Input,
  build: boolean,
) {
  const evidence = yield* RuntimeEvidence;
  const { command, publicKey } = yield* transaction((tx) =>
    claim(tx, ownerId, input, build, evidence),
  );
  const result = yield* requestExecution(command, publicKey);
  if (!result) return;
  yield* transaction(async (tx) => {
    const { request, key } = await authorize(tx, ownerId, input, build);
    const run = request.execution;
    if (
      request.state !== "recovery" ||
      run?.operationId !== command.operationId
    )
      return;
    const [node] = await tx
      .select()
      .from(nodes)
      .where(
        and(
          eq(nodes.id, command.nodeId),
          eq(nodes.publicKey, publicKey),
          isNull(nodes.revokedAt),
        ),
      )
      .for("update");
    if (!node) return;
    if (result.state === "running") {
      if (
        run.bootId &&
        (run.bootId !== result.bootId ||
          run.credentialId !== result.credentialId)
      )
        return;
      await tx
        .update(starts)
        .set({ execution: { ...run, ...result } })
        .where(
          and(
            key,
            sql`clock_timestamp()<to_timestamp(${run.expiresAt}::double precision/1000)`,
          ),
        );
      return;
    }
    await tx
      .update(starts)
      .set({ state: "released", execution: { ...run, state: result.state } })
      .where(key);
  });
});

export function checkExecution(ownerId: string, input: Input) {
  return execute(ownerId, input, false);
}

// Builds remain coordinator-only, with their separately approved build profile.
export function checkBuildExecution(ownerId: string, input: Input) {
  return execute(ownerId, input, true);
}

export const stopExpiredChecks = Effect.fn("stopExpiredChecks")(function* () {
  const expired = yield* Effect.tryPromise({
    try: () =>
      database
        .select()
        .from(starts)
        .where(
          and(
            eq(starts.state, "recovery"),
            sql`(${starts.execution}->>'expiresAt')::bigint<=extract(epoch from clock_timestamp())*1000`,
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  yield* Effect.forEach(
    expired,
    (item) =>
      execute(
        item.ownerId,
        {
          action: "stop",
          requestId: item.requestId,
          projectId: item.projectId,
          serviceId: item.serviceId,
          hook: item.workload === "customer-hook-attempt",
        },
        item.workload === "build",
      ).pipe(Effect.ignore),
    { concurrency: 4, discard: true },
  );
});
