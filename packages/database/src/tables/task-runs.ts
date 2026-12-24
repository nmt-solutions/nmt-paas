import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { Projects, ProjectServices } from "./project";
import { TaskReleasePins } from "./resource-starts";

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
    parentRunId: uuid(),
    rootRunId: uuid().notNull(),
    depth: integer().notNull(),
    payload: text(),
    payloadBytes: integer().notNull(),
    state: text({ enum: ["queued", "running", "terminal"] })
      .notNull()
      .default("queued"),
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
    result: text().notNull(),
  },
  (result) => [
    primaryKey({ columns: [result.ownerId, result.runId] }),
    foreignKey({
      columns: [result.ownerId, result.runId],
      foreignColumns: [TaskRuns.ownerId, TaskRuns.runId],
    }).onDelete("cascade"),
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
