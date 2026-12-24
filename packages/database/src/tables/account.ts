import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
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
    // Part of total usage already settled against purchased compute.
    purchasedUsedMilliCuMs: bigint({ mode: "number" }).notNull().default(0),
    grantedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    restoredAt: timestamp({ withTimezone: true }),
  },
  (grant) => [
    primaryKey({ columns: [grant.ownerId, grant.monthStart] }),
    check("month_start", sql`extract(day from ${grant.monthStart}) = 1`),
    check("positive_grant", sql`${grant.includedMilliCuMs} > 0`),
    check("nonnegative_usage", sql`${grant.usedMilliCuMs} >= 0`),
    check(
      "purchased_usage",
      sql`${grant.purchasedUsedMilliCuMs} between 0 and ${grant.usedMilliCuMs}`,
    ),
  ],
);

export type QuoteTerms = {
  version: "inr-v1";
  currency: "INR";
  catalogVersion: string;
  priceVersion: string;
  grantVersion: string;
  currentPlan: string;
  includedMilliCuMs: number;
  totalIncludedMilliCuMs: number;
  usedMilliCuMs: number;
  purchasedUsedMilliCuMs: number;
  periodEnd: string;
  periodSeconds: number;
  remainingSeconds: number;
  immediatePaise: number;
  addedMilliCuMs: number;
  purchase:
    | {
        kind: "plan";
        plan: string;
        computeProfiles: string[];
        postgresSizes: number[];
        buildProfile: string;
        monthlyCuHours: number;
        previousMonthlyPaise: number;
        monthlyPaise: number;
        consent: "new" | "replacement";
        methods: string[];
      }
    | {
        kind: "extension";
        cuHours: number;
        carryForwardMonths: number;
        expiresAt: string;
        maxActiveCu: number;
        maximumUsableMilliCuMs: number;
        consent: "one-time";
      };
};

// Quotes are append-only. Sequence orders reviews even within one second.
export const AccountQuotes = pgTable(
  "AccountQuotes",
  {
    quoteId: uuid().primaryKey().defaultRandom(),
    sequence: bigint({ mode: "bigint" }).generatedAlwaysAsIdentity(),
    ownerId: text().notNull(),
    monthStart: date().notNull(),
    offerKey: text().notNull(),
    issuedAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    providerPlanId: text(),
    terms: jsonb().$type<QuoteTerms>().notNull(),
  },
  (quote) => [
    foreignKey({
      columns: [quote.ownerId, quote.monthStart],
      foreignColumns: [
        MonthlyComputeGrants.ownerId,
        MonthlyComputeGrants.monthStart,
      ],
    }),
    index("latest_account_quote").on(quote.ownerId, quote.sequence),
    check(
      "quote_period",
      sql`
      date_trunc('month', ${quote.issuedAt} at time zone 'UTC')::date = ${quote.monthStart}
      and ${quote.expiresAt} = least(
        ${quote.issuedAt} + interval '900 seconds',
        (${quote.monthStart} + interval '1 month') at time zone 'UTC'
      )`,
    ),
  ],
);

// Dates are UTC calendar boundaries. A purchase is never copied into
// another period, even if it remains spendable there.
export const ComputeExtensions = pgTable(
  "ComputeExtensions",
  {
    purchaseId: uuid().primaryKey(),
    ownerId: text().notNull(),
    monthStart: date().notNull(),
    catalogVersion: text().notNull(),
    grantedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    carryForwardMonths: integer().notNull(),
    expiresOn: date().notNull(),
    grantedMilliCuMs: bigint({ mode: "number" }).notNull(),
    spentMilliCuMs: bigint({ mode: "number" }).notNull().default(0),
  },
  (extension) => [
    foreignKey({
      columns: [extension.ownerId, extension.monthStart],
      foreignColumns: [
        MonthlyComputeGrants.ownerId,
        MonthlyComputeGrants.monthStart,
      ],
    }),
    index("extension_expiry").on(extension.ownerId, extension.expiresOn),
    check(
      "extension_balance",
      sql`${extension.grantedMilliCuMs} > 0 and ${extension.spentMilliCuMs} between 0 and ${extension.grantedMilliCuMs}`,
    ),
    check(
      "extension_term",
      sql`${extension.carryForwardMonths} >= 0 and ${extension.expiresOn} = ${extension.monthStart} + make_interval(months => ${extension.carryForwardMonths} + 1)`,
    ),
  ],
);

// A charge survives retirement and removal of the operational records.
// Names and customer content never become part of the billing history.
export const ExecutionUsage = pgTable(
  "ExecutionUsage",
  {
    executionId: uuid().primaryKey(),
    ownerId: text().notNull(),
    monthStart: date().notNull(),
    projectId: integer().notNull(),
    serviceId: uuid().notNull(),
    workload: text({
      enum: [
        "frontend",
        "backend",
        "database",
        "build",
        "task-attempt",
        "customer-hook-attempt",
      ],
    }).notNull(),
    milliCu: integer().notNull(),
    runningMs: bigint({ mode: "number" }).notNull(),
  },
  (entry) => [
    foreignKey({
      columns: [entry.ownerId, entry.monthStart],
      foreignColumns: [
        MonthlyComputeGrants.ownerId,
        MonthlyComputeGrants.monthStart,
      ],
    }),
    index("monthly_usage").on(entry.ownerId, entry.monthStart),
    check(
      "positive_compute",
      sql`${entry.milliCu} > 0 and ${entry.runningMs} > 0`,
    ),
    check(
      "metered_workload",
      sql`${entry.workload} in ('frontend','backend','database','build','task-attempt','customer-hook-attempt')`,
    ),
  ],
);
