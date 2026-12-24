import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { Artifacts } from "./artifacts";
import { UserAccounts } from "./account";
import { Projects, ProjectServices } from "./project";
import {
  ResourceStarts,
  TaskReleasePins,
  type HookPolicy,
} from "./resource-starts";

// Keep a removed save request recognizable without retaining its task or input.
export const RemovedScheduleRequests = pgTable(
  "RemovedScheduleRequests",
  {
    ownerId: text()
      .notNull()
      .references(() => UserAccounts.ownerId, { onDelete: "cascade" }),
    requestId: uuid().notNull(),
  },
  (row) => [primaryKey({ columns: [row.ownerId, row.requestId] })],
);

export const TaskSchedules = pgTable(
  "TaskSchedules",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text().notNull(),
    requestId: uuid().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    scope: text().notNull(),
    taskId: text().notNull(),
    payload: text().notNull(),
    intervalMinutes: integer().notNull(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    nextAt: timestamp({ withTimezone: true }).notNull(),
    lastSkipped: text({
      enum: ["missed", "allowance", "queue", "objects", "held", "task", "plan"],
    }),
  },
  (schedule) => [
    uniqueIndex("schedule_request").on(schedule.ownerId, schedule.requestId),
    index("schedule_due").on(schedule.nextAt, schedule.id),
    index("service_schedules").on(schedule.serviceId),
    check("schedule_interval", sql`${schedule.intervalMinutes} >= 1`),
    check("schedule_minute", sql`extract(second from ${schedule.nextAt}) = 0`),
  ],
);

// One queued row reserves one slot and exactly the encoded input bytes.
// Preserve the original JSON text, including escapes unsupported by jsonb.
export const TaskRuns = pgTable(
  "TaskRuns",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    keyHash: text().notNull(),
    fingerprint: text().notNull(),
    // A removed schedule must leave its accepted occurrences intact.
    scheduleId: uuid(),
    scheduledFor: timestamp({ withTimezone: true }),
    parentRunId: uuid(),
    rootRunId: uuid().notNull(),
    depth: integer().notNull(),
    payload: text(),
    payloadBytes: integer().notNull(),
    retryLimit: integer().notNull().default(0),
    waitLimit: integer().notNull().default(0),
    // The accepted limits let cleanup record the next intent even when
    // publication, hardware or the current plan cannot authorize a guest.
    hooks: jsonb().$type<{
      timeoutSeconds: number;
      onFailure?: HookPolicy;
      onCancel?: HookPolicy;
    }>(),
    hookState: text({
      enum: [
        "queued",
        "running",
        "succeeded",
        "failed",
        "interrupted",
        "expired",
      ],
    }),
    state: text({ enum: ["queued", "running", "terminal"] })
      .notNull()
      .default("queued"),
    cancelRequestedAt: timestamp({ withTimezone: true }),
    terminalAt: timestamp({ withTimezone: true }),
    retentionDays: integer().notNull(),
    acceptedAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`statement_timestamp()`),
    deadline: timestamp({ withTimezone: true }).notNull(),
  },
  (run) => [
    primaryKey({ columns: [run.ownerId, run.runId] }),
    foreignKey({
      columns: [run.ownerId, run.runId],
      foreignColumns: [TaskReleasePins.ownerId, TaskReleasePins.runId],
    }),
    uniqueIndex("task_request_key").on(
      run.projectId,
      run.environmentId,
      run.keyHash,
    ),
    uniqueIndex("task_occurrence")
      .on(run.scheduleId, run.scheduledFor)
      .where(sql`${run.scheduleId} IS NOT NULL`),
    check(
      "task_occurrence_time",
      sql`
      (${run.scheduleId} IS NULL) = (${run.scheduledFor} IS NULL)
      AND extract(second from ${run.scheduledFor}) = 0`,
    ),
    foreignKey({
      columns: [run.ownerId, run.parentRunId],
      foreignColumns: [run.ownerId, run.runId],
    }),
    index("task_descendants").on(run.ownerId, run.rootRunId, run.parentRunId),
    check(
      "task_lineage",
      sql`
      (${run.parentRunId} IS NULL AND ${run.rootRunId} = ${run.runId} AND ${run.depth} = 0)
      OR (${run.parentRunId} IS NOT NULL AND ${run.rootRunId} <> ${run.runId}
        AND ${run.parentRunId} <> ${run.runId} AND ${run.depth} > 0)
    `,
    ),
    index("task_run_history").on(run.serviceId, run.acceptedAt),
    index("task_queue_by_owner")
      .on(run.ownerId)
      .where(sql`${run.state} = 'queued'`),
    check(
      "task_payload_bytes",
      sql`${run.payloadBytes} > 0 AND octet_length(${run.payload}) = ${run.payloadBytes}`,
    ),
    check(
      "task_retention",
      sql`${run.retentionDays} > 0 AND (
      (${run.state} IN ('queued','running') AND ${run.terminalAt} IS NULL AND ${run.payload} IS NOT NULL)
      OR (${run.state} = 'terminal' AND ${run.terminalAt} IS NOT NULL AND ${run.terminalAt} >= ${run.acceptedAt})
    )`,
    ),
    check("task_run_deadline", sql`${run.deadline} > ${run.acceptedAt}`),
    check(
      "task_cancel_request",
      sql`${run.cancelRequestedAt} IS NULL OR (
        ${run.state} <> 'queued' AND ${run.cancelRequestedAt} >= ${run.acceptedAt}
        AND ${run.cancelRequestedAt} < ${run.deadline}
      )`,
    ),
    check("task_retry_limit", sql`${run.retryLimit} between 0 and 10`),
    check("task_wait_limit", sql`${run.waitLimit} between 0 and 10000`),
    check(
      "terminal_task_hook",
      sql`${run.hookState} is null or (
      ${run.state} = 'terminal' and ${run.hooks} is not null
      and ${run.hooks} ? (case when ${run.cancelRequestedAt} is null then 'onFailure' else 'onCancel' end)
      and ${run.hookState} in ('queued','running','succeeded','failed','interrupted','expired')
    )`,
    ),
  ],
);

// A reservation belongs to exactly one attempt. A completed attempt keeps
// its signed stop and usage on the original ResourceStarts row.
export const TaskAttempts = pgTable(
  "TaskAttempts",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    number: integer().notNull(),
    hookNumber: integer(),
    requestId: uuid().notNull(),
    startedAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    finishedAt: timestamp({ withTimezone: true }),
    outcome: text({
      enum: ["succeeded", "failed", "interrupted", "checkpointed"],
    }),
    decision: text({
      enum: [
        "retry",
        "resume",
        "succeeded",
        "off",
        "exhausted",
        "deadline",
        "cancelled",
        "retired",
      ],
    }),
    retryAt: timestamp({ withTimezone: true }),
  },
  (attempt) => [
    primaryKey({ columns: [attempt.ownerId, attempt.runId, attempt.number] }),
    foreignKey({
      columns: [attempt.ownerId, attempt.runId],
      foreignColumns: [TaskRuns.ownerId, TaskRuns.runId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [attempt.ownerId, attempt.requestId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }),
    uniqueIndex("task_attempt_request").on(attempt.ownerId, attempt.requestId),
    uniqueIndex("task_one_active_attempt")
      .on(attempt.ownerId, attempt.runId)
      .where(sql`${attempt.finishedAt} is null`),
    check(
      "task_attempt_number",
      sql`${attempt.number} between 1 and 10011 + coalesce(${attempt.hookNumber}, 0)
      and ${attempt.hookNumber} between 1 and 3`,
    ),
    check(
      "task_attempt_outcome",
      sql`
      (${attempt.finishedAt} is null and ${attempt.outcome} is null and ${attempt.decision} is null and ${attempt.retryAt} is null)
      or (${attempt.finishedAt} is not null and ${attempt.outcome} is not null and ${attempt.decision} is not null
        and (${attempt.decision} = 'retry') = (${attempt.retryAt} is not null)
        and ${attempt.retryAt} >= ${attempt.finishedAt}
        and ((${attempt.outcome} = 'succeeded' and ${attempt.decision} = 'succeeded')
          or (${attempt.outcome} = 'checkpointed' and ${attempt.decision} in ('resume','deadline','cancelled','retired'))
          or (${attempt.outcome} in ('failed','interrupted') and ${attempt.decision} in ('retry','off','exhausted','deadline','cancelled','retired'))))
    `,
    ),
  ],
);

// The originating attempt identifies the wait. Its signed cleanup is
// independent of the progress, which expires with the task input.
export const TaskCheckpoints = pgTable(
  "TaskCheckpoints",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    number: integer().notNull(),
    executionId: uuid().notNull(),
    generation: integer().notNull(),
    resumeAt: timestamp({ withTimezone: true }).notNull(),
    progress: text().notNull(),
  },
  (checkpoint) => [
    primaryKey({
      columns: [checkpoint.ownerId, checkpoint.runId, checkpoint.number],
    }),
    foreignKey({
      columns: [checkpoint.ownerId, checkpoint.runId, checkpoint.number],
      foreignColumns: [
        TaskAttempts.ownerId,
        TaskAttempts.runId,
        TaskAttempts.number,
      ],
    }).onDelete("cascade"),
    check(
      "task_checkpoint_size",
      sql`octet_length(${checkpoint.progress}) between 1 and 1000000`,
    ),
  ],
);

export const TaskRunOutbox = pgTable(
  "TaskRunOutbox",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    notificationId: uuid().unique(),
    dueAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (intent) => [
    index("task_due").on(intent.dueAt),
    primaryKey({ columns: [intent.ownerId, intent.runId] }),
    foreignKey({
      columns: [intent.ownerId, intent.runId],
      foreignColumns: [TaskRuns.ownerId, TaskRuns.runId],
    }),
  ],
);

// The customer result has its own shorter retention period. Never put the
// result or the guest credential in a permanent reservation or receipt.
export const TaskResults = pgTable(
  "TaskResults",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    executionId: uuid().notNull(),
    generation: integer().notNull(),
    result: text(),
    artifactId: uuid().references(() => Artifacts.id),
  },
  (result) => [
    primaryKey({ columns: [result.ownerId, result.runId] }),
    foreignKey({
      columns: [result.ownerId, result.runId],
      foreignColumns: [TaskRuns.ownerId, TaskRuns.runId],
    }).onDelete("cascade"),
    check(
      "task_result_location",
      sql`num_nonnulls(${result.result},${result.artifactId}) = 1`,
    ),
    check(
      "task_result_size",
      sql`octet_length(${result.result}) between 1 and 16000000`,
    ),
  ],
);

// A backend key grants submission only. Job attempts need a trusted
// parent identity and can never use a service-wide key to create roots.
export const TaskTriggerCredentials = pgTable(
  "TaskTriggerCredentials",
  {
    verifier: text().primaryKey(),
    ownerId: text().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    consumerId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    scope: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (key) => [
    uniqueIndex("one_backend_task_key").on(key.serviceId, key.consumerId),
    check("task_key_caller", sql`${key.serviceId} <> ${key.consumerId}`),
  ],
);
