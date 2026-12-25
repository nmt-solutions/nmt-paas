import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { SecurityAudit } from "@repo/database/schema";
import { sql } from "@repo/database/drizzle-orm";
import { catalog } from "./platform-catalog";

const retentionHours =
  catalog.executionDefaults.securityAuditRetentionDays * 24;
const cutoff = sql`statement_timestamp() - ${retentionHours} * interval '1 hour'`;

export const AuditSearch = Schema.Struct({
  before: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
  days: Schema.optionalKey(Schema.Literals([1, 7, 30])),
  category: Schema.optionalKey(
    Schema.Literals([
      "policy",
      "secret",
      "identity",
      "command",
      "release",
      "billing",
      "backup",
    ]),
  ),
});

class AuditUnavailable extends Schema.TaggedError<AuditUnavailable>()(
  "AuditUnavailable",
  {},
) {}

type AuditItem = {
  id: string;
  createdAt: number;
  category: string;
  actor: string;
  action: string;
  resourceId: string | null;
  revision: number | null;
  subjectId: string | null;
  projectId: number | null;
  appId: number | null;
};

export const auditIdentity = Effect.fnUntraced(function* (
  principalId: string,
  action:
    | "Signed in"
    | "Administrator verified"
    | "Session revoked"
    | "Revocation unconfirmed",
) {
  yield* Effect.tryPromise({
    try: () =>
      database.insert(SecurityAudit).values({
        principalId,
        category: "identity",
        actor: action === "Administrator verified" ? "Operator" : "Owner",
        action,
      }),
    catch: () => new AuditUnavailable(),
  });
});

export const auditHistory = Effect.fn("auditHistory")(function* (
  principalId: string,
  search: typeof AuditSearch.Type,
) {
  const page = yield* Effect.tryPromise({
    try: () =>
      database.execute<AuditItem>(sql`
      with visible as not materialized (
      select a.*
      from "SecurityAudit" a
      left join "ProvisioningPools" pool on pool.id=a."poolId" and pool."operatorId"=a."principalId"
      left join "WorkloadNodes" n on n.id=a."nodeId" and n."ownerId"=a."principalId"
      left join "DisposableTargets" target on target.id=a."targetId" and target."ownerId"=a."principalId"
      left join "Projects" p on p.id=coalesce(a."projectId",target."projectId") and p."userId"=a."principalId"
        and (a."targetId" is not null or p."productionEnvironmentId"=a."environmentId") and p."resourceStatus"='active'
      left join "ProjectServices" s on s.id=a."serviceId" and s."projectId"=p.id
        and s."createdBy"=a."principalId" and s.retirement is null
      left join "Apps" app on app.id=a."appId" and app."projectId"=p.id
        and app."createdBy"=a."principalId" and app."resourceStatus"='active'
      where a."principalId"=${principalId}
        and a."createdAt" > ${cutoff}
        ${search.days ? sql`and a."createdAt" > statement_timestamp() - ${search.days * 24} * interval '1 hour'` : sql``}
        and (a."poolId" is null or pool.id is not null)
        and (a."nodeId" is null or n.id is not null)
        and (a."targetId" is null or (target.id is not null and p."createdBy"=a."principalId"))
        and (a."projectId" is null or p.id is not null)
        and (a."serviceId" is null or s.id is not null)
        and (a."appId" is null or app.id is not null)
        ${search.category ? sql`and a.category=${search.category}` : sql``}
      )
      select a.id, (extract(epoch from a."createdAt") * 1000)::float8 as "createdAt", a.category, a.actor, a.action,
        coalesce(a."poolId",a."serviceId",a."targetId",a."nodeId") as "resourceId", a.revision,
        a."subjectId", a."projectId", a."appId"
      from visible a
      ${
        search.before
          ? sql`where (a."createdAt",a.id) < (
        select "createdAt", id from visible where id=${search.before}
      )`
          : sql``
      }
      order by a."createdAt" desc, a.id desc
      limit 11
    `),
    catch: () => new AuditUnavailable(),
  });
  return { items: page.rows.slice(0, 10), older: page.rows.length > 10 };
});

// Multiple console processes can drain a backlog without claiming the same rows.
// Even when maintenance is offline, the search cutoff still applies.
export const pruneSecurityAudit = Effect.fn("pruneSecurityAudit")(function* () {
  const result = yield* Effect.tryPromise({
    try: () =>
      database.execute<{ removed: number }>(sql`
      with history as (
        delete from "SecurityAudit" where id in (
          select id from "SecurityAudit" where "createdAt" <= ${cutoff}
          order by "createdAt",id limit 250 for update skip locked
        ) returning id
      ), access as (
        delete from "SecretAccessEvents" where id in (
          select id from "SecretAccessEvents" where "createdAt" <= ${cutoff}
          order by "createdAt",id limit 250 for update skip locked
        ) returning id
      )
      select ((select count(*) from history)+(select count(*) from access))::int as removed
    `),
    catch: () => new AuditUnavailable(),
  });
  return result.rows[0]!.removed;
});

const maintenance = globalThis as typeof globalThis & {
  auditCleanupStarted?: boolean;
};

export function startAuditCleanup() {
  if (maintenance.auditCleanupStarted) return;
  maintenance.auditCleanupStarted = true;

  async function clean() {
    const removed = await Effect.runPromise(
      pruneSecurityAudit().pipe(
        Effect.catch(() =>
          Effect.as(
            Effect.logWarning("Audit cleanup unavailable. Retrying."),
            0,
          ),
        ),
      ),
    );
    setTimeout(() => void clean(), removed >= 250 ? 1000 : 60000).unref();
  }
  void clean();
}
