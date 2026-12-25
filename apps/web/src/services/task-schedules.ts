import "server-only";
import { RuntimeEvidence } from "./service-hardware";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { serialize } from "@nmt/jobs";
import { taskId } from "@nmt/jobs/contract";
import { database } from "@repo/database";
import { and, eq, gte, isNull, or, sql } from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  Projects as projects,
  ProjectServices as services,
  RemovedScheduleRequests as removedRequests,
  TaskSchedules as schedules,
} from "@repo/database/schema";
import { currentJobRelease } from "./job-releases";
import { grantExhausted } from "./account";
import { jobSettingsScope } from "./job-settings";
import { minimumScheduleMinutes } from "./platform-catalog";
import { ProjectId, ProjectUnavailable } from "./project-definitions";
import { currentInstallation } from "./source-releases";
import { tasksEnabled } from "./task-attempt";
import {
  lockTaskService,
  PinUnavailable,
  type RunTarget,
} from "./task-release-pins";
import {
  acceptOccurrence,
  checkTaskStorage,
  SubmissionRejected,
} from "./task-submission";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Target = Omit<RunTarget, "runId">;
const uuid = Schema.String.check(Schema.isUUID());
const fields = { projectId: ProjectId, environmentId: uuid, serviceId: uuid };

const CreateSchedule = Schema.Struct({
  ...fields,
  registrationId: uuid,
  requestId: uuid,
  taskId,
  payload: Schema.Json,
  intervalMinutes: Schema.Int.check(
    Schema.isBetween({
      minimum: minimumScheduleMinutes,
      maximum: 2_147_483_647,
    }),
  ),
});
const RemoveSchedule = Schema.Struct({ ...fields, scheduleId: uuid });

export class ScheduleRejected extends Schema.TaggedError<ScheduleRejected>()(
  "ScheduleRejected",
  { reason: Schema.Literals(["schedules", "removed", "scheduleConflict"]) },
) {}

function failure(cause: unknown) {
  if (
    cause instanceof ScheduleRejected ||
    cause instanceof PinUnavailable ||
    cause instanceof SubmissionRejected
  )
    return cause;
  return new PinUnavailable({
    reason: cause instanceof ProjectUnavailable ? "scope" : "storage",
  });
}

function matches(target: Target) {
  return and(
    eq(schedules.ownerId, target.ownerId),
    eq(schedules.projectId, target.projectId),
    eq(schedules.environmentId, target.environmentId),
    eq(schedules.serviceId, target.serviceId),
  );
}

// Retiring a service releases its slots without having to acquire locks on
// every sibling project. The caller already holds the shared account lock.
const activeProject = and(
  eq(projects.id, schedules.projectId),
  eq(projects.userId, schedules.ownerId),
  eq(projects.productionEnvironmentId, schedules.environmentId),
  eq(projects.resourceStatus, "active"),
);
const activeService = and(
  eq(services.id, schedules.serviceId),
  eq(services.createdBy, schedules.ownerId),
  eq(services.projectId, schedules.projectId),
  eq(services.kind, "job"),
  isNull(services.retirement),
);

function activeSchedules(tx: Tx, ownerId: string) {
  return tx
    .select({ id: schedules.id })
    .from(schedules)
    .innerJoin(projects, activeProject)
    .innerJoin(services, activeService)
    .where(eq(schedules.ownerId, ownerId))
    .orderBy(schedules.createdAt, schedules.id);
}

export const saveSchedule = Effect.fn("saveSchedule")(function* (
  ownerId: string,
  request: unknown,
) {
  if (!tasksEnabled) return yield* new PinUnavailable({ reason: "scope" });
  const input = yield* Schema.decodeUnknownEffect(CreateSchedule)(request, {
    onExcessProperty: "error",
  });
  const {
    projectId,
    serviceId,
    environmentId,
    requestId,
    intervalMinutes,
    taskId,
  } = input;
  const target = { ownerId, projectId, serviceId, environmentId };
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { service, terms } = await lockTaskService(tx, target);
        // Removal and save hold the same account lock. A delayed retry must
        // never re-enable recurring work that the owner has already stopped.
        const [removed] = await tx
          .select()
          .from(removedRequests)
          .where(
            and(
              eq(removedRequests.ownerId, ownerId),
              eq(removedRequests.requestId, requestId),
            ),
          );
        if (removed) throw new ScheduleRejected({ reason: "removed" });
        const release = await currentJobRelease(tx, target);
        const installation = await currentInstallation(tx, ownerId);
        if (!service.source || !installation || !release)
          throw new ProjectUnavailable();
        const scope = jobSettingsScope(
          service,
          environmentId,
          installation,
          service.source,
        );
        if (release.implementation.settingsScope !== scope)
          throw new ProjectUnavailable();
        const registration = release.implementation.registration;
        let payload: string;
        try {
          payload = serialize(
            input.payload,
            Math.min(terms.maxPayloadBytes, registration.maxPayloadBytes),
          );
        } catch {
          throw new SubmissionRejected({ reason: "payload" });
        }
        const [existing] = await tx
          .select()
          .from(schedules)
          .where(
            and(
              eq(schedules.ownerId, ownerId),
              eq(schedules.requestId, requestId),
            ),
          );
        if (existing) {
          if (
            existing.projectId !== projectId ||
            existing.environmentId !== environmentId ||
            existing.serviceId !== serviceId ||
            existing.taskId !== taskId ||
            existing.intervalMinutes !== intervalMinutes ||
            existing.payload !== payload ||
            existing.scope !== scope
          )
            throw new ScheduleRejected({ reason: "scheduleConflict" });
          return { id: existing.id };
        }
        if (
          release.releaseId !== input.registrationId ||
          !registration.tasks.some((item) => item.id === taskId)
        )
          throw new PinUnavailable({ reason: "task" });
        const active = await activeSchedules(tx, ownerId);
        if (active.length >= terms.maxSchedules)
          throw new ScheduleRejected({ reason: "schedules" });
        await checkTaskStorage(
          tx,
          ownerId,
          Buffer.byteLength(payload),
          terms.maxArtifactAndTaskObjectBytes,
        );
        const [saved] = await tx
          .insert(schedules)
          .values({
            ...target,
            requestId,
            taskId,
            payload,
            scope,
            intervalMinutes,
            nextAt: sql`date_trunc('minute', "scheduleTime"(), 'UTC') + ${intervalMinutes} * interval '1 minute'`,
          })
          .returning({ id: schedules.id });
        if (!saved) throw new ProjectUnavailable();
        return saved;
      }),
    catch: failure,
  }).pipe(Effect.uninterruptible);
});

export const removeSchedule = Effect.fn("removeSchedule")(function* (
  ownerId: string,
  request: unknown,
) {
  const input = yield* Schema.decodeUnknownEffect(RemoveSchedule)(request, {
    onExcessProperty: "error",
  });
  const target = { ...input, ownerId };
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await lockTaskService(tx, target);
        const [removed] = await tx
          .delete(schedules)
          .where(and(matches(target), eq(schedules.id, input.scheduleId)))
          .returning({ id: schedules.id, requestId: schedules.requestId });
        if (!removed) throw new ProjectUnavailable();
        await tx
          .insert(removedRequests)
          .values({ ownerId, requestId: removed.requestId });
        return { id: removed.id };
      }),
    catch: failure,
  }).pipe(Effect.uninterruptible);
});

type Schedule = typeof schedules.$inferSelect;

async function missedDuringSuspension(
  tx: Tx,
  ownerId: string,
  due: DateTime.Utc,
) {
  const reset = DateTime.startOf(due, "month");
  const month = DateTime.formatIsoDateUtc(reset);
  const current = and(
    eq(grants.monthStart, month),
    or(grantExhausted, gte(grants.restoredAt, DateTime.toDateUtc(due))),
  );

  // Renewal is automatic at midnight, even when the first read that creates
  // a grant happens later. Only an exhausted previous month means a pause.
  const atReset = DateTime.toEpochMillis(reset) === DateTime.toEpochMillis(due);
  const previous = atReset
    ? and(
        sql`${grants.monthStart} = (${month}::date - interval '1 month')::date`,
        grantExhausted,
      )
    : undefined;
  const [blocked] = await tx
    .select({ month: grants.monthStart })
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), or(current, previous)))
    .for("update");
  return !!blocked;
}

async function acceptDue(
  tx: Tx,
  schedule: Schedule,
  due: DateTime.Utc,
  evidence: unknown,
): Promise<Schedule["lastSkipped"]> {
  if (await missedDuringSuspension(tx, schedule.ownerId, due)) {
    return "allowance";
  }

  try {
    // A business refusal still consumes the minute. Roll back any partial
    // pin before committing that decision. Storage faults retry the cursor.
    await tx.transaction((savepoint) =>
      acceptOccurrence(savepoint, schedule, DateTime.toDateUtc(due), evidence),
    );
    return null;
  } catch (cause) {
    if (cause instanceof SubmissionRejected) {
      if (cause.reason === "objects") return "objects";
      return cause.reason === "payload" ? "task" : "queue";
    }
    if (cause instanceof PinUnavailable) {
      switch (cause.reason) {
        case "allowance":
        case "held":
          return cause.reason;
        case "size":
          return "plan";
        case "task":
        case "scope":
          return "task";
      }
    }
    throw cause;
  }
}

async function processSchedule(
  candidate: Target & { id: string },
  evidence: unknown,
) {
  await database.transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout='5s'`);
    const { terms } = await lockTaskService(tx, candidate);
    const key = and(matches(candidate), eq(schedules.id, candidate.id));
    const [schedule] = await tx
      .select()
      .from(schedules)
      .where(key)
      .for("update");
    if (!schedule) return;

    // Recheck the cursor after waiting for competing workers. Always keep the
    // original phase, even after an outage spanning multiple intervals.
    const [clock] = await tx
      .select({
        now: sql<Date>`"scheduleTime"()`.mapWith(schedules.nextAt),
      })
      .from(schedules)
      .where(key);
    if (!clock || schedule.nextAt > clock.now) return;
    const step = schedule.intervalMinutes * 60_000;
    const elapsed = clock.now.getTime() - schedule.nextAt.getTime();
    const due = DateTime.add(DateTime.makeUnsafe(schedule.nextAt), {
      minutes: Math.floor(elapsed / step) * schedule.intervalMinutes,
    });
    const nextAt = DateTime.toDateUtc(
      DateTime.add(due, { minutes: schedule.intervalMinutes }),
    );
    let lastSkipped: Schedule["lastSkipped"] = null;
    if (elapsed % step >= 60_000) {
      lastSkipped = "missed";
    } else {
      // After a downgrade keep the earliest schedules eligible. Preserve
      // the others and advance their cursors until a slot is available.
      const eligible = await activeSchedules(tx, candidate.ownerId).limit(
        terms.maxSchedules,
      );
      lastSkipped = eligible.some((item) => item.id === schedule.id)
        ? await acceptDue(tx, schedule, due, evidence)
        : "plan";
    }
    await tx.update(schedules).set({ nextAt, lastSkipped }).where(key);
  });
}

type Cursor = Pick<Schedule, "id" | "nextAt">;
const batchSize = 100;

function dueSchedules(after?: Cursor) {
  return Effect.tryPromise({
    try: () =>
      database
        .select({
          ownerId: schedules.ownerId,
          projectId: schedules.projectId,
          environmentId: schedules.environmentId,
          serviceId: schedules.serviceId,
          id: schedules.id,
          nextAt: schedules.nextAt,
        })
        .from(schedules)
        .innerJoin(projects, activeProject)
        .innerJoin(services, activeService)
        .where(
          and(
            sql`${schedules.nextAt} <= (select "scheduleTime"())`,
            after
              ? sql`(${schedules.nextAt}, ${schedules.id}) > (${after.nextAt.toISOString()}::timestamptz, ${after.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(schedules.nextAt, schedules.id)
        .limit(batchSize),
    catch: failure,
  });
}

export const sweepSchedules = Effect.fn("sweepSchedules")(function* () {
  if (!tasksEnabled) return;
  const evidence = yield* RuntimeEvidence;
  // Finish the sweep even when one project is locked or unavailable.
  // Failed cursors remain due for the next pass, including after restart.
  let after: Cursor | undefined;
  let failed = false;
  do {
    const batch = yield* dueSchedules(after);
    const results = yield* Effect.forEach(
      batch,
      (candidate) =>
        Effect.result(
          Effect.tryPromise({
            try: () => processSchedule(candidate, evidence),
            catch: failure,
          }).pipe(Effect.uninterruptible),
        ),
      { concurrency: 4 },
    );
    if (results.some(Result.isFailure)) failed = true;
    after = batch.length === batchSize ? batch.at(-1) : undefined;
  } while (after);
  if (failed) return yield* new PinUnavailable({ reason: "storage" });
});
