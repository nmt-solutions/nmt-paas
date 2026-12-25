import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import { grantExhausted, utcMonth } from "./account";
import { visibleNotices } from "./owner-notices";

class HealthUnavailable extends Schema.TaggedError<HealthUnavailable>()(
  "HealthUnavailable",
  {},
) {}

type Health = {
  recoveryTime: Date | null;
  payment: string | null;
  quota: boolean;
  notification: string | null;
  backup: string | null;
  archive: string | null;
  provisioning: string | null;
  held: string | null;
};

// The console uses the existing execution recovery query for runtime incidents.
export const operationalHealth = Effect.fn("operationalHealth")(function* (
  principalId: string,
) {
  const result = yield* Effect.tryPromise({
    try: () =>
      database.execute<Health>(sql`
      select (select "recoveredAt" from "ControlPlane") as "recoveryTime",
      (select o."quoteId" from "PaymentOrders" o join "AccountQuotes" q using ("quoteId")
        where q."ownerId"=${principalId} and o.state='review'
        order by o."createdAt" limit 1) as payment,
      exists (
        select 1 from "MonthlyComputeGrants"
        where "ownerId"=${principalId} and "monthStart"=(${utcMonth})::date and ${grantExhausted}
      ) as quota,
      (
        select notice.id from (
          ${visibleNotices}
            and n."ownerId"=${principalId} and n.status in ('failed','review','unknown','bounced')
          order by n.sequence desc limit 1
        ) notice
      ) as notification,
      (
        select b.id from "PostgresBackups" b
        join "Projects" p on p.id=b."projectId" and p."userId"=b."ownerId"
          and p."productionEnvironmentId"=b."environmentId" and p."resourceStatus"='active'
        join "ProjectServices" s on s.id=b."serviceId" and s."projectId"=p.id
          and s."createdBy"=b."ownerId" and s.kind='database' and s.retirement is null
        where b."ownerId"=${principalId}
          and (b.state='unavailable' or (b.state='failed' and not exists (
            select 1 from "PostgresBackups" newer
            where newer."ownerId"=b."ownerId" and newer."volumeId"=b."volumeId"
              and newer."serviceId"=s.id and newer."environmentId"=b."environmentId"
              and newer."createdAt">b."createdAt" and newer.state='verified'
              and (b.kind='manual' or newer.kind='scheduled')
          )))
        order by b."createdAt" desc,b.id limit 1
      ) as backup,
      (
        select s.id from "PostgresHistory" h
        join "Projects" p on p.id=h."projectId" and p."userId"=h."ownerId"
          and p."productionEnvironmentId"=h."environmentId" and p."resourceStatus"='active'
        join "ProjectServices" s on s.id=h."serviceId" and s."projectId"=p.id
          and s."createdBy"=h."ownerId" and s.kind='database' and s.retirement is null
        where h."ownerId"=${principalId} and h.failure is not null
        order by s.id limit 1
      ) as archive,
      (
        select o.id from "ProvisioningOperations" o
        join "ProvisioningPools" pool on pool.id=o."poolId"
        left join "WorkerRetirements" retirement on retirement."operationId"=o.id
        where pool."operatorId"=${principalId} and (
          (o.state='uncertain' and (o."preflightFailed" or o."maasBlocked"
            or o."checkingAt" is null or o."checkingAt" <= statement_timestamp()-interval '60 seconds'))
          or (retirement.stage <> 'released' and retirement.problem is not null)
        )
        order by o."createdAt",o.id limit 1
      ) as provisioning,
      (
        select o.id from "ProvisioningOperations" o
        join "ProvisioningPools" pool on pool.id=o."poolId"
        where pool."operatorId"=${principalId} and o.state='cleaned'
        order by o."createdAt",o.id limit 1
      ) as held
    `),
    catch: () => new HealthUnavailable(),
  });
  return result.rows[0]!;
});
