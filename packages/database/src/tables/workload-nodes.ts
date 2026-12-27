import {
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

// A trusted administrator supplies the identity and reviewed bundle independently
// of the node listener. No management API can register or change these pins.
export const WorkloadNodes = pgTable("WorkloadNodes", {
  id: uuid().primaryKey().defaultRandom(),
  ownerId: text().notNull(),
  name: text().notNull(),
  hostId: text().notNull().unique(),
  publicKey: text().notNull().unique(),
  bundleDigest: text().notNull(),
  revision: integer().notNull().default(0),
  action: text({ enum: ["enroll", "check"] }),
  challenge: uuid(),
  startedAt: timestamp({ withTimezone: true }),
  finishedAt: timestamp({ withTimezone: true }),
  receipt: jsonb(),
  enrolledAt: timestamp({ withTimezone: true }),
  drainingAt: timestamp({ withTimezone: true }),
  revokedAt: timestamp({ withTimezone: true }),
});

// Inventory administrators grant access to a single machine. The immutable
// operator identity remains the one used in signed node requests.
export const WorkloadNodeAdmins = pgTable(
  "WorkloadNodeAdmins",
  {
    nodeId: uuid()
      .notNull()
      .references(() => WorkloadNodes.id),
    userId: text().notNull(),
    grantedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.nodeId, table.userId] })],
);
