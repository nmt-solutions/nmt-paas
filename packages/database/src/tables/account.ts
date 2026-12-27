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
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const UserAccounts = pgTable(
  "UserAccounts",
  {
    ownerId: text().primaryKey(),
    plan: text().notNull(),
    // Exclusive end of verified cover. Grace never moves this boundary.
    planExpiresOn: date(),
    managementWindow: jsonb().$type<number[]>().notNull().default([]),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (account) => [
    check("known_plan", sql`${account.plan} IN ('Free', 'Starter', 'Pro')`),
  ],
);

// Keep past usage after retirement. A replacement or a second domain for the
// same service instance shares its rate with any other open response.
export const PublicTransfers = pgTable(
  "PublicTransfers",
  {
    ownerId: text()
      .notNull()
      .references(() => UserAccounts.ownerId),
    monthStart: date().notNull(),
    serviceId: uuid().notNull(),
    environmentId: uuid().notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    releasedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (row) => [
    primaryKey({
      columns: [row.ownerId, row.monthStart, row.serviceId, row.environmentId],
    }),
    check("positive_transfer", sql`${row.bytes} > 0`),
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
    renewalState: text({ enum: ["provisional", "fallback", "settled"] }),
    renewalPaymentId: text()
      .unique()
      .references(() => RenewalCharges.paymentId),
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
    index("pending_renewal_grants")
      .on(grant.monthStart, grant.ownerId)
      .where(sql`${grant.renewalState} = 'provisional'`),
    check(
      "renewal_settlement",
      sql`(${grant.renewalState} is null or ${grant.renewalState} in ('provisional','fallback','settled'))
        and (${grant.renewalState} is not distinct from 'settled') = (${grant.renewalPaymentId} is not null)`,
    ),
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
        renewalCycles?: number;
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

// The quote is also the immutable receipt. Commit the intent before making
// the one external create request, even if the response is subsequently lost.
export const PaymentOrders = pgTable(
  "PaymentOrders",
  {
    quoteId: uuid()
      .primaryKey()
      .references(() => AccountQuotes.quoteId),
    merchantId: text().notNull(),
    mode: text({ enum: ["test", "live"] }).notNull(),
    orderId: text().unique(),
    state: text({
      enum: [
        "unknown",
        "pending",
        "failed",
        "authorized",
        "expired",
        "review",
        "granted",
        "refunded",
        "disputed",
      ],
    }).notNull(),
    paymentId: text().unique(),
    checkAt: timestamp({ withTimezone: true }).default(
      sql`clock_timestamp() + interval '30 seconds'`,
    ),
    grantedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (order) => [
    index("payment_recovery").on(order.checkAt),
    check("order_mode", sql`${order.mode} in ('test','live')`),
    check(
      "order_state",
      sql`${order.state} in ('unknown','pending','failed','authorized','expired','review','granted','refunded','disputed')`,
    ),
    check(
      "order_binding",
      sql`${order.state} in ('unknown','review') or ${order.orderId} is not null`,
    ),
    check(
      "granted_payment",
      sql`${order.state} <> 'granted' or ${order.grantedAt} is not null`,
    ),
    check(
      "confirmed_grant",
      sql`${order.grantedAt} is null or (${order.orderId} is not null and ${order.paymentId} is not null)`,
    ),
  ],
);

// A subscription can collect only from the month after its paid Order.
// Keep the slot even on timeout. A retry can only recover that intent.
export const RenewalIntents = pgTable(
  "RenewalIntents",
  {
    // A scheduled change needs its own identity even when the original
    // Order already backs a different subscription.
    id: uuid().primaryKey(),
    quoteId: uuid()
      .notNull()
      .references(() => PaymentOrders.quoteId),
    ownerId: text()
      .notNull()
      .references(() => UserAccounts.ownerId),
    startsOn: date().notNull(),
    subscriptionId: text().unique(),
    replacedBy: uuid(),
    changeKey: text(),
    nextPlan: text({ enum: ["Free", "Starter"] }),
    downgrade: jsonb().$type<{
      priceVersion: string;
      planId: string;
      cycles: number;
      amount: number;
      methods: string[];
      monthlyCuHours: number;
      start: number;
    }>(),
    cancelRequestedAt: timestamp({ withTimezone: true }),
    state: text({
      enum: [
        "replacing",
        "ready",
        "unknown",
        "pending",
        "authorized",
        "cancelled",
        "review",
      ],
    }).notNull(),
    requestedAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    checkAt: timestamp({ withTimezone: true }).default(
      sql`clock_timestamp() + interval '30 seconds'`,
    ),
    revision: integer().notNull().default(0),
  },
  (intent) => [
    foreignKey({ columns: [intent.replacedBy], foreignColumns: [intent.id] }),
    check(
      "scheduled_change",
      sql`(${intent.changeKey} is null and ${intent.nextPlan} is null and ${intent.id} = ${intent.quoteId}) or
       (${intent.changeKey} is not null and ${intent.nextPlan} in ('Free','Starter') and ${intent.nextPlan} is not null and ${intent.id} <> ${intent.quoteId})`,
    ),
    uniqueIndex("one_intended_renewal")
      .on(intent.ownerId, intent.startsOn)
      .where(sql`${intent.replacedBy} is null`),
    unique("one_replaced_renewal").on(intent.replacedBy),
    index("renewal_recovery").on(intent.checkAt),
    check("renewal_boundary", sql`extract(day from ${intent.startsOn}) = 1`),
    check(
      "renewal_state",
      sql`${intent.state} in ('replacing','ready','unknown','pending','authorized','cancelled','review')`,
    ),
    check(
      "subscription_binding",
      sql`${intent.state} in ('replacing','ready','unknown','review') or ${intent.subscriptionId} is not null or (${intent.nextPlan} is not distinct from 'Free' and ${intent.state}='cancelled')`,
    ),
  ],
);

// A signed charge can precede subscription binding. Keep its payment
// identity independently of event IDs and the current intended collector.
export const RenewalCharges = pgTable(
  "RenewalCharges",
  {
    paymentId: text().primaryKey(),
    subscriptionId: text().notNull(),
    orderId: text().notNull(),
    merchantId: text().notNull(),
    mode: text({ enum: ["test", "live"] }).notNull(),
    amount: bigint({ mode: "number" }).notNull(),
    period: date(),
    state: text({
      enum: [
        "checking",
        "waiting",
        "captured",
        "refunding",
        "refunded",
        "review",
      ],
    })
      .notNull()
      .default("checking"),
    refundKey: uuid().notNull().defaultRandom().unique(),
    refundId: text().unique(),
    checkAt: timestamp({ withTimezone: true }).default(sql`clock_timestamp()`),
    revision: integer().notNull().default(0),
  },
  (charge) => [
    index("renewal_charge_recovery").on(charge.checkAt),
    index("subscription_charges").on(charge.subscriptionId, charge.period),
    uniqueIndex("one_subscription_capture")
      .on(charge.subscriptionId, charge.period)
      .where(sql`${charge.state} = 'captured'`),
    check(
      "renewal_charge_state",
      sql`${charge.state} in ('checking','waiting','captured','refunding','refunded','review')`,
    ),
    check(
      "renewal_capture_period",
      sql`${charge.state} in ('checking','review') or ${charge.period} is not null`,
    ),
  ],
);

// Retain only the verified routing fields and digest, never the signed
// envelope, signature or payment instrument. Delivery may precede binding.
export const PaymentInbox = pgTable(
  "PaymentInbox",
  {
    merchantId: text().notNull(),
    mode: text({ enum: ["test", "live"] }).notNull(),
    eventId: text().notNull(),
    digest: text().notNull(),
    event: text().notNull(),
    paymentId: text(),
    orderId: text(),
    amount: bigint({ mode: "number" }),
    subscriptionId: text(),
    eventTime: timestamp({ withTimezone: true }).notNull(),
    receivedAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    checkedAt: timestamp({ withTimezone: true }),
  },
  (event) => [
    primaryKey({ columns: [event.merchantId, event.mode, event.eventId] }),
    index("payment_notifications").on(event.paymentId, event.checkedAt),
    index("payment_events").on(event.orderId, event.checkedAt),
    index("subscription_events").on(event.subscriptionId, event.checkedAt),
    check(
      "payment_or_subscription",
      sql`
      (${event.subscriptionId} is null and ${event.paymentId} is not null and ${event.amount} is not null)
      or (${event.subscriptionId} is not null and ${event.paymentId} is null and ${event.amount} is null and ${event.orderId} is null)
    `,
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
