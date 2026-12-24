import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { serialize } from "@nmt/jobs";
import { trigger } from "@nmt/jobs/contract";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  ResourceStarts as starts,
  TaskRuns as runs,
  TaskRunOutbox as outbox,
  type TaskSchedules,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { effectivePlan } from "./account";
import { catalog, planTerms } from "./platform-catalog";
import { inputExpired } from "./job-releases";
import {
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";
import {
  pinTaskRelease,
  retryLimit,
  PinUnavailable,
  type PinRequest,
} from "./task-release-pins";
import { authenticateBackend, InvalidTaskKey } from "./task-credentials";
import { RuntimeEvidence } from "./service-hardware";
import type { TaskGuest } from "./task-broker";

const uuid = Schema.String.check(Schema.isUUID());
export const ConsoleSubmission = Schema.Struct({
  projectId: ProjectId,
  serviceId: uuid,
  environmentId: uuid,
  ...trigger.fields,
});

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

// Object member order and the latest published version are not part of a
// caller's intent. Keep array order and store the original encoded payload.
function requestFingerprint(request: unknown) {
  const canonical = JSON.stringify(request, (_, value: unknown) => {
    if (!Predicate.isObject(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
  return digest(canonical);
}

export class SubmissionRejected extends Schema.TaggedError<SubmissionRejected>()(
  "SubmissionRejected",
  {
    reason: Schema.Literals([
      "count",
      "bytes",
      "objects",
      "payload",
      "invalid",
      "fanout",
    ]),
  },
) {}

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

// pinTaskRelease holds the owner's account row across all projects. Read
// reservations after that lock, then insert this one before releasing it.
// Keep one slot and the original bytes while a running attempt can requeue.
// Otherwise another project can fill the queue before signed cleanup.
export async function checkQueue(
  tx: Tx,
  ownerId: string,
  payloadBytes: number,
  returningRunId?: string,
) {
  const [usage] = await tx
    .select({
      plan: effectivePlan,
      count: sql<number>`count(${runs.runId})::int`,
      bytes: sql<number>`coalesce(sum(${runs.payloadBytes}),0)`.mapWith(Number),
    })
    .from(accounts)
    .leftJoin(
      runs,
      and(
        eq(runs.ownerId, accounts.ownerId),
        // A checkpoint can convert an existing retry reservation into a
        // wait. Exclude its own slot before charging it once below.
        returningRunId ? sql`${runs.runId} <> ${returningRunId}` : undefined,
        sql`(${runs.state} = 'queued' or ${runs.hookState} in ('queued','running') or (
          ${runs.state} = 'running' and (
            ${runs.hooks} is not null or ${runs.retryLimit} > (
              select count(*) from "TaskAttempts" a
              where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
                and a.decision='retry'
            ) or exists (
              select 1 from "TaskAttempts" a
              join "TaskCheckpoints" c using ("ownerId","runId",number)
              where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
                and a."finishedAt" is null
            )
          )
        ))`,
      ),
    )
    .where(eq(accounts.ownerId, ownerId))
    .groupBy(accounts.plan, accounts.planExpiresOn);
  if (!usage) throw new ProjectUnavailable();
  const terms = planTerms(usage.plan);
  if (usage.count >= terms.maxQueuedRuns)
    throw new SubmissionRejected({ reason: "count" });
  if (usage.bytes + payloadBytes > terms.maxQueuedPayloadBytes)
    throw new SubmissionRejected({ reason: "bytes" });
  return terms;
}

// The caller holds the account lock. Count retained data across projects
// until collection, including a published image only once per digest.
export async function checkTaskStorage(
  tx: Tx,
  ownerId: string,
  bytes: number,
  limit: number,
) {
  const usage = await tx.execute<{ available: boolean }>(sql`
    WITH images AS (
      SELECT max((release #>> '{provenance,receipt,bytes}')::bigint) AS bytes
      FROM "ResourceStarts"
      WHERE "ownerId"=${ownerId} AND workload='build'
        AND release #>> '{provenance,outcome}'='published'
      GROUP BY release #>> '{provenance,receipt,image}'
    )
    SELECT coalesce((SELECT sum(bytes) FROM images),0)
      + coalesce((SELECT sum("payloadBytes") FROM "TaskRuns"
          WHERE "ownerId"=${ownerId} AND payload IS NOT NULL),0)
      + coalesce((SELECT sum(octet_length(payload)) FROM "TaskSchedules" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(result)) FROM "TaskResults" WHERE "ownerId"=${ownerId}),0)
      + coalesce((SELECT sum(octet_length(progress)) FROM "TaskCheckpoints" WHERE "ownerId"=${ownerId}),0)
      + ${bytes}::bigint <= ${limit}::bigint AS available
  `);
  if (!usage.rows[0]?.available)
    throw new SubmissionRejected({ reason: "objects" });
}

type Child = {
  kind: "child";
  consumerId: string;
  parentRunId: string;
  rootRunId: string;
  depth: number;
};
type Caller =
  | { kind: "console" }
  | { kind: "submission"; consumerId: string; scope: string }
  | { kind: "schedule"; scheduleId: string; scheduledFor: Date; scope: string }
  | Child;

async function checkFanout(
  tx: Tx,
  ownerId: string,
  caller: Child,
  terms: ReturnType<typeof planTerms>,
) {
  if (caller.depth > catalog.executionDefaults.maxFanoutDepth)
    throw new SubmissionRejected({ reason: "fanout" });
  const [usage] = await tx
    .select({
      children: sql<number>`count(*) FILTER (WHERE ${runs.parentRunId} = ${caller.parentRunId})::int`,
      descendants: sql<number>`count(${runs.parentRunId})::int`,
    })
    .from(runs)
    .where(
      and(eq(runs.ownerId, ownerId), eq(runs.rootRunId, caller.rootRunId)),
    );
  if (
    !usage ||
    usage.children >= terms.maxChildRunsPerParent ||
    usage.descendants >= terms.maxFanoutDescendantsPerRoot
  )
    throw new SubmissionRejected({ reason: "fanout" });
}

async function accept(
  tx: Tx,
  ownerId: string,
  input: typeof ConsoleSubmission.Type,
  caller: Caller,
) {
  const { projectId, serviceId, environmentId, taskId, idempotencyKey } = input;
  const target = { ownerId, projectId, environmentId, serviceId };
  let origin: PinRequest["origin"];
  if (caller.kind === "schedule") {
    origin = { kind: "schedule", scheduleId: caller.scheduleId };
  } else if (caller.kind === "console") {
    origin = caller;
  } else {
    origin = { kind: "submission", consumerId: caller.consumerId };
  }
  const keyHash = digest(idempotencyKey);
  const [existing] = await tx
    .select({
      id: runs.runId,
      fingerprint: runs.fingerprint,
      state: runs.state,
      expired: inputExpired,
    })
    .from(runs)
    .where(
      and(
        eq(runs.ownerId, ownerId),
        eq(runs.projectId, projectId),
        eq(runs.environmentId, environmentId),
        eq(runs.keyHash, keyHash),
      ),
    );
  const runId = existing?.id ?? randomUUID();
  const pin = await Effect.runPromise(
    pinTaskRelease(tx, {
      ...target,
      runId,
      taskId,
      origin,
    }),
  );
  if (caller.kind === "submission" && caller.scope !== pin.settingsScope)
    throw new InvalidTaskKey();
  if (caller.kind === "schedule" && caller.scope !== pin.settingsScope)
    throw new PinUnavailable({ reason: "scope" });
  let payload: string;
  try {
    payload = serialize(input.payload, pin.maxPayloadBytes);
  } catch {
    throw new SubmissionRejected({ reason: "payload" });
  }
  const parentRunId = caller.kind === "child" ? caller.parentRunId : null;
  const fingerprint = requestFingerprint([
    target,
    origin,
    parentRunId,
    taskId,
    input.payload,
  ]);
  if (existing) {
    if (existing.fingerprint !== fingerprint)
      throw new PinUnavailable({ reason: "conflict" });
    return {
      id: runId,
      version: pin.version,
      state: existing.state,
      expired: existing.expired,
    };
  }
  const payloadBytes = Buffer.byteLength(payload);
  const terms = await checkQueue(tx, ownerId, payloadBytes);
  if (caller.kind === "child") await checkFanout(tx, ownerId, caller, terms);
  await checkTaskStorage(
    tx,
    ownerId,
    payloadBytes,
    terms.maxArtifactAndTaskObjectBytes,
  );
  const { defaultRunLifetimeSeconds } = catalog.executionDefaults;
  await tx.insert(runs).values({
    ...target,
    runId,
    scheduleId: caller.kind === "schedule" ? caller.scheduleId : null,
    scheduledFor: caller.kind === "schedule" ? caller.scheduledFor : null,
    parentRunId,
    rootRunId: caller.kind === "child" ? caller.rootRunId : runId,
    depth: caller.kind === "child" ? caller.depth : 0,
    payload,
    payloadBytes,
    retryLimit: retryLimit(pin.task.retries),
    hooks: pin.hookHardware
      ? {
          timeoutSeconds: terms.maxHookSeconds,
          onFailure: pin.task.onFailure,
          onCancel: pin.task.onCancel,
        }
      : null,
    waitLimit: terms.maxWaitsPerRun,
    retentionDays: terms.terminalTaskDataRetentionDays,
    keyHash,
    fingerprint,
    deadline: sql`statement_timestamp() + ${defaultRunLifetimeSeconds} * interval '1 second'`,
  });
  await tx.insert(outbox).values({ ownerId, runId });
  return {
    id: runId,
    version: pin.version,
    state: "queued" as const,
    expired: false,
  };
}

// Only a locked database schedule can supply this origin. The separator is
// outside the printable client key alphabet, so callers cannot preempt a slot.
export function acceptOccurrence(
  tx: Tx,
  schedule: typeof TaskSchedules.$inferSelect,
  scheduledFor: Date,
) {
  const { ownerId, projectId, environmentId, serviceId, taskId, id, scope } =
    schedule;
  return accept(
    tx,
    ownerId,
    {
      projectId,
      environmentId,
      serviceId,
      taskId,
      idempotencyKey: `schedule\0${id}\0${scheduledFor.toISOString()}`,
      payload: JSON.parse(schedule.payload),
    },
    { kind: "schedule", scheduleId: id, scheduledFor, scope },
  );
}

function failure(cause: unknown) {
  if (
    cause instanceof PinUnavailable ||
    cause instanceof SubmissionRejected ||
    cause instanceof InvalidTaskKey
  )
    return cause;
  return new PinUnavailable({
    reason: cause instanceof ProjectUnavailable ? "scope" : "storage",
  });
}

export const submitTask = Effect.fn("submitTask")(function* (
  ownerId: string,
  input: typeof ConsoleSubmission.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        // Lock before looking up the key. A concurrent retry must see the
        // winner's commit before choosing a run ID or a newer version.
        const project = await lockProject(tx, ownerId, input.projectId);
        if (project.environmentId !== input.environmentId)
          throw new ProjectUnavailable();
        return accept(tx, ownerId, input, { kind: "console" });
      }),
    catch: failure,
  });
});

// Only the private broker supplies this authenticated guest. A run ID
// survives retries and waits, so it cannot identify the current writer.
export const submitChildTask = Effect.fn("submitChildTask")(function* (
  guest: TaskGuest,
  serviceId: string,
  input: typeof trigger.Type,
) {
  const evidence = yield* RuntimeEvidence;
  const { authorizeTaskGuest } = yield* Effect.promise(
    () => import("./task-broker"),
  );
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { run, execution, attempt, guard } = await authorizeTaskGuest(
          tx,
          guest,
          evidence,
        );
        if (attempt.hookNumber || !execution.taskVerifier)
          throw new ProjectUnavailable();
        const { ownerId, projectId, environmentId } = run;
        const receipt = await accept(
          tx,
          ownerId,
          { ...input, projectId, environmentId, serviceId },
          {
            kind: "child",
            consumerId: run.serviceId,
            parentRunId: run.runId,
            rootRunId: run.rootRunId,
            depth: run.depth + 1,
          },
        );
        // The parent reservation is locked. Check the live lease after
        // admission so expiry rolls back even a newly inserted child.
        const [current] = await tx
          .select({ id: starts.requestId })
          .from(starts)
          .where(guard);
        if (!current) throw new ProjectUnavailable();
        return receipt;
      }),
    catch: failure,
  });
});

export const triggerTask = Effect.fn("triggerTask")(function* (
  authorization: string | null,
  input: typeof trigger.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { ownerId, consumerId, scope, ...target } =
          await authenticateBackend(tx, authorization);
        return accept(
          tx,
          ownerId,
          { ...input, ...target },
          { kind: "submission", consumerId, scope },
        );
      }),
    catch: failure,
  });
});
