import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const UserAccounts = pgTable(
  "UserAccounts",
  {
    ownerId: text().primaryKey(),
    plan: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (account) => [
    check("known_plan", sql`${account.plan} IN ('Free', 'Starter', 'Pro')`),
  ],
);

export const MonthlyComputeGrants = pgTable(
  "MonthlyComputeGrants",
  {
    ownerId: text()
      .notNull()
      .references(() => UserAccounts.ownerId),
    monthStart: date().notNull(),
    catalogVersion: text().notNull(),
    includedMilliCuMs: bigint({ mode: "number" }).notNull(),
    usedMilliCuMs: bigint({ mode: "number" }).notNull().default(0),
    grantedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    restoredAt: timestamp({ withTimezone: true }),
  },
  (grant) => [
    primaryKey({ columns: [grant.ownerId, grant.monthStart] }),
    check("month_start", sql`extract(day from ${grant.monthStart}) = 1`),
    check("positive_grant", sql`${grant.includedMilliCuMs} > 0`),
    check("nonnegative_usage", sql`${grant.usedMilliCuMs} >= 0`),
  ],
);
