import {
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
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
