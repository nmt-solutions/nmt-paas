import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { WorkloadNodes } from "./workload-nodes";

// The independent ControlAuthority is deliberately outside this schema.
export const ControlPlane = pgTable(
  "ControlPlane",
  {
    singleton: boolean().primaryKey().default(true),
    cluster: text()
      .notNull()
      .default(sql`current_setting('cluster_name')`),
    db: text()
      .notNull()
      .default(sql`current_database()`),
    epoch: uuid(),
    activation: uuid().defaultRandom(),
    checkpoint: uuid(),
    recoveredAt: timestamp({ withTimezone: true }),
  },
  (table) => [check("control_singleton", sql`${table.singleton}`)],
);

export const ControlNodeHolds = pgTable("ControlNodeHolds", {
  nodeId: uuid()
    .primaryKey()
    .references(() => WorkloadNodes.id),
  epoch: uuid().notNull(),
  revision: integer().notNull(),
});
