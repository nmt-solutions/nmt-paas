import "server-only";
import * as DateTime from "effect/DateTime";
import type { database } from "@repo/database";
import { and, eq, or, sql, type SQLWrapper } from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
const graceHours = catalog.providers.billing.renewalGraceHours;
const units = catalog.units.oneCuHourInMilliCuMilliseconds;

export function collectionStatus(
  state: typeof grants.$inferSelect.renewalState,
  start: DateTime.Utc,
) {
  if (!state) return null;
  return {
    state,
    deadline: DateTime.formatIso(DateTime.add(start, { hours: graceHours })),
  };
}

// This expression also runs on read-only hardware and worker paths, before
// anyone opens the monthly grant. Keep the outer account explicitly qualified
// inside correlated subqueries, including in single-table projections.
const gracePlan = sql<string | null>`(
  select coalesce(r."nextPlan", q.terms->'purchase'->>'plan')
  from "RenewalIntents" r
  join "AccountQuotes" q on q."quoteId" = r."quoteId" and q."ownerId" = r."ownerId"
  join "PaymentOrders" o on o."quoteId" = q."quoteId"
  join "MonthlyComputeGrants" prior on prior."ownerId" = r."ownerId"
    and prior."monthStart" = "UserAccounts"."planExpiresOn" - interval '1 month'
  left join "RenewalCharges" paid on paid."paymentId" = prior."renewalPaymentId"
    and paid.period = prior."monthStart"
  left join "RenewalIntents" previous on previous."subscriptionId" = paid."subscriptionId"
    and previous."quoteId" = q."quoteId" and previous."ownerId" = r."ownerId"
  where r."ownerId" = "UserAccounts"."ownerId"
    and r."startsOn" <= "UserAccounts"."planExpiresOn"
    and r."startsOn" + make_interval(months => coalesce(
      r.downgrade->>'cycles', q.terms->'purchase'->>'renewalCycles')::int)
      > "UserAccounts"."planExpiresOn"
    and r."replacedBy" is null and r."cancelRequestedAt" is null
    and r.state = 'authorized' and r."subscriptionId" is not null
    and o.state = 'granted' and q.terms->'purchase'->>'kind' = 'plan'
    and (q."monthStart" + interval '1 month' = r."startsOn" or r.downgrade is not null)
    and r."nextPlan" is distinct from 'Free'
    and not exists (
      select 1 from "MonthlyComputeGrants" g
      where g."ownerId" = r."ownerId" and g."monthStart" = "UserAccounts"."planExpiresOn"
        and g."renewalState" = 'fallback'
    )
    and not exists (
      select 1 from "PaymentInbox" e
      where e."merchantId" = o."merchantId" and e.mode = o.mode
        and (e.event like 'payment.dispute.%' or e.event like 'refund.%')
        and e."paymentId" = o."paymentId"
    )
    and not exists (
      select 1 from "RenewalCharges" c
      left join "PaymentInbox" e on e."paymentId" = c."paymentId"
        and e."merchantId" = o."merchantId" and e.mode = o.mode
      where c."subscriptionId" = r."subscriptionId"
        and (c.period is null or c.period = "UserAccounts"."planExpiresOn")
        and (c.state = 'review' or e.event like 'payment.dispute.%' or e.event like 'refund.%')
    )
    and (
      (r."startsOn" = "UserAccounts"."planExpiresOn"
        and q."monthStart" = prior."monthStart"
        and q.terms->'purchase'->>'plan' = "UserAccounts".plan)
      or (paid.state = 'captured' and paid."checkAt" is null
        and coalesce(previous."nextPlan", q.terms->'purchase'->>'plan') = "UserAccounts".plan
        and (previous.id = r.id or (previous."replacedBy" = r.id and r."nextPlan" = 'Starter')))
    )
    and not exists (
      select 1 from "RenewalIntents" newer
      where newer."ownerId" = r."ownerId" and newer."replacedBy" is null
        and newer."startsOn" > r."startsOn"
        and newer."startsOn" <= "UserAccounts"."planExpiresOn"
    )
)`;

export function withinGrace(boundary: SQLWrapper | string) {
  return sql<boolean>`clock_timestamp() <
    (${boundary}::timestamp at time zone 'UTC') + ${graceHours} * interval '1 hour'`;
}

const beforeDeadline = withinGrace(accounts.planExpiresOn);

export const effectivePlan = sql<string>`case
  when ${accounts.planExpiresOn} is null
    or (clock_timestamp() at time zone 'UTC')::date < ${accounts.planExpiresOn}
    then ${accounts.plan}
  when ${beforeDeadline} then coalesce(${gracePlan}, 'Free')
  else 'Free' end`;

// The first observer may arrive after expiry. Keep a durable explanation
// for this month without ever making the provisional amount available.
export async function openRenewalMonth(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
) {
  const [current] = await tx
    .select({ eligible: gracePlan, open: beforeDeadline })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId));
  const plan = current?.open && current.eligible ? current.eligible : "Free";
  if (current?.eligible) {
    await tx
      .insert(grants)
      .values({
        ownerId,
        monthStart,
        catalogVersion: catalog.catalogVersion,
        renewalState: current.open ? "provisional" : "fallback",
        includedMilliCuMs: planTerms(plan).monthlyCuHours * units,
      })
      .onConflictDoNothing();
  }
  if (plan === "Free") await endGrace(tx, ownerId, monthStart);
  return plan;
}

// Cleanup runs even when admission or the payment adapter is unavailable.
// Bound each pass and skip owners currently settling a payment or a lease.
export async function closeExpiredGrace(tx: Transaction) {
  const due = await tx
    .select({ ownerId: grants.ownerId, monthStart: grants.monthStart })
    .from(grants)
    .innerJoin(accounts, eq(accounts.ownerId, grants.ownerId))
    .where(
      and(
        eq(grants.renewalState, "provisional"),
        or(
          sql`not (${withinGrace(grants.monthStart)})`,
          eq(effectivePlan, "Free"),
        ),
      ),
    )
    .orderBy(grants.monthStart, grants.ownerId)
    .limit(64)
    .for("update", { of: accounts, skipLocked: true });
  for (const { ownerId, monthStart } of due) {
    await endGrace(tx, ownerId, monthStart);
  }
}

// Caller holds the owner lock. Leave consumption and extension debits intact.
export async function endGrace(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
) {
  await tx
    .update(grants)
    .set({
      renewalState: "fallback",
      includedMilliCuMs: catalog.plans.free.monthlyCuHours * units,
    })
    .where(
      and(
        eq(grants.ownerId, ownerId),
        eq(grants.monthStart, monthStart),
        eq(grants.renewalState, "provisional"),
      ),
    );
}
