import { sql, type SQLWrapper } from "drizzle-orm";
import { UserAccounts as accounts } from "../tables/account";
import catalog from "../../../../docs/config/platform-defaults.v1.json";

const graceHours = catalog.providers.billing.renewalGraceHours;

// This expression also runs on read-only hardware and worker paths, before
// anyone opens the monthly grant. Keep the outer account explicitly qualified
// inside correlated subqueries, including in single-table projections.
export const gracePlan = sql<string | null>`(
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

export const beforeDeadline = withinGrace(accounts.planExpiresOn);

export const effectivePlan = sql<string>`case
  when ${accounts.planExpiresOn} is null
    or (clock_timestamp() at time zone 'UTC')::date < ${accounts.planExpiresOn}
    then ${accounts.plan}
  when ${beforeDeadline} then coalesce(${gracePlan}, 'Free')
  else 'Free' end`;
