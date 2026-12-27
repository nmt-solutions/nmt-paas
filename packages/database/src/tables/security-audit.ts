import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// No cascading references. Evidence must survive the disposal of its subject.
// Read authority is resolved against the current resource on every page.
export const SecurityAudit = pgTable(
  "SecurityAudit",
  {
    id: uuid().primaryKey().defaultRandom(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    principalId: text().notNull(),
    category: text().notNull(),
    actor: text().notNull(),
    action: text().notNull(),
    projectId: integer(),
    environmentId: uuid(),
    serviceId: uuid(),
    appId: integer(),
    nodeId: uuid(),
    targetId: uuid(),
    subjectId: uuid(),
    poolId: uuid(),
    revision: integer(),
  },
  (event) => [
    index("audit_history").on(event.principalId, event.createdAt, event.id),
    index("audit_category").on(
      event.principalId,
      event.category,
      event.createdAt,
      event.id,
    ),
    index("audit_expiry").on(event.createdAt, event.id),
  ],
);
