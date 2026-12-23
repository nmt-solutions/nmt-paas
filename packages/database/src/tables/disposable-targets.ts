import {
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// Provisioned separately by a trusted operator. The console can read approvals
// but has no registration endpoint. No FK to the project being removed.
export const DisposableTargets = pgTable("DisposableTargets", {
  id: uuid().primaryKey(),
  databaseName: text().notNull(),
  clusterId: text().notNull(),
  hostId: text().notNull(),
  projectId: integer().notNull().unique(),
  ownerId: text().notNull(),
  inventory: jsonb().notNull(),
});

export const TargetInitializations = pgTable("TargetInitializations", {
  targetId: uuid()
    .primaryKey()
    .references(() => DisposableTargets.id),
  operatorId: text().notNull(),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  report: jsonb().notNull(),
  completedAt: timestamp({ withTimezone: true }),
});

// An intent survives a lost response or a stopped management process.
// Approval identity outlives disposable project cleanup.
export const NodeOperations = pgTable(
  "NodeOperations",
  {
    id: uuid().primaryKey().defaultRandom(),
    targetId: uuid()
      .notNull()
      .references(() => DisposableTargets.id),
    runtimeId: text().notNull(),
    revision: integer().notNull(),
    operatorId: text().notNull(),
    action: text({ enum: ["inspect", "stop", "start"] }).notNull(),
    state: text({ enum: ["unknown", "denied", "running", "stopped"] })
      .notNull()
      .default("unknown"),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    // Claim each observation once, including the first one, before node I/O.
    unique("NodeOperations_runtime_revision").on(
      table.targetId,
      table.runtimeId,
      table.revision,
    ),
  ],
);
