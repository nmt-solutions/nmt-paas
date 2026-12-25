import "server-only";
import type { database } from "@repo/database";
import {
  and,
  eq,
  gt,
  inArray,
  isNull,
  isNotNull,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  Projects,
  ProjectServices as services,
  TaskRuns as runs,
  UserAccounts as accounts,
  ResourceStarts as starts,
} from "@repo/database/schema";

import {
  hardwareChoices,
  planAllowsSize,
  platformHardware,
} from "./hardware-profiles";
import type { planTerms } from "./platform-catalog";
import { effectivePlan } from "./renewal-grace";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export async function accountHardware(
  tx: Transaction,
  ownerId: string,
  terms: ReturnType<typeof planTerms>,
  evidence: unknown,
) {
  const build = platformHardware(terms, "frontend", "build", evidence);
  const choices = {
    frontend: hardwareChoices(terms, "frontend", evidence),
    backend: hardwareChoices(terms, "backend", evidence),
    database: hardwareChoices(terms, "database", evidence),
    job: hardwareChoices(terms, "job", evidence),
    hook: hardwareChoices(terms, "job", evidence, true),
    build: build ? [build] : [],
  };
  const saved = await tx
    .select({
      projectId: Projects.id,
      project: Projects.name,
      service: services.name,
      kind: services.kind,
      selection: services.hardware,
      hook: services.hookHardware,
    })
    .from(services)
    .innerJoin(Projects, eq(Projects.id, services.projectId))
    .where(
      and(
        eq(Projects.userId, ownerId),
        eq(Projects.resourceStatus, "active"),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        or(isNotNull(services.hardware), isNotNull(services.hookHardware)),
      ),
    )
    .orderBy(Projects.name, services.name, services.id);

  const unavailable = [];
  for (const { selection, hook, kind, ...service } of saved) {
    for (const [target, size] of [
      [kind, selection],
      ["hook", hook],
    ] as const) {
      if (!size) {
        continue;
      }

      const verified = choices[target].some(
        (item) =>
          item.catalogVersion === size.catalogVersion &&
          item.profileId === size.profileId &&
          item.storageBytes === size.storageBytes,
      );
      if (!verified) {
        unavailable.push({
          ...service,
          target,
          entitled: planAllowsSize(terms, kind, size),
        });
      }
    }
  }
  return { choices, unavailable };
}

export function waitingStarts(tx: Transaction, ownerId: string) {
  return tx
    .select({
      projectId: Projects.id,
      project: Projects.name,
      service: services.name,
      workload: starts.workload,
      reason: starts.reason,
      deadline: starts.deadline,
      total: sql<number>`count(*) over ()::int`,
    })
    .from(starts)
    .innerJoin(Projects, eq(Projects.id, starts.projectId))
    .innerJoin(services, eq(services.id, starts.serviceId))
    .where(
      and(
        eq(starts.ownerId, ownerId),
        eq(Projects.userId, ownerId),
        eq(Projects.resourceStatus, "active"),
        eq(Projects.productionEnvironmentId, starts.environmentId),
        eq(services.projectId, Projects.id),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        inArray(starts.state, ["queued", "waiting"]),
        gt(starts.deadline, sql`clock_timestamp()`),
      ),
    )
    .orderBy(starts.deadline, starts.requestId)
    .limit(10);
}

export async function persistentBytes(
  tx: Transaction,
  ownerId: string,
  proposal?:
    | { serviceId: string; storageBytes: number }
    | { requestId: string },
) {
  const change = proposal && "serviceId" in proposal ? proposal : null;
  const candidate =
    proposal && "requestId" in proposal ? proposal.requestId : null;
  // A choice pays for one usable disk, including while stopped. An overlap,
  // failed candidate or restore can leave more. Match only one disk of the
  // selected size and collapse repeated cleanup receipts by volume identity.
  const usage = await tx.execute<{ bytes: string }>(sql`
    with choices as (
      select s.id, p."productionEnvironmentId" as environment,
        case when s.id=${change?.serviceId ?? null}::uuid then ${change?.storageBytes ?? null}::bigint
          else (s.hardware->>'storageBytes')::bigint end as bytes
      from "ProjectServices" s join "Projects" p on p.id=s."projectId"
      where p."userId"=${ownerId} and s."createdBy"=${ownerId}
        and p."resourceStatus"='active' and s.retirement is null and s.kind<>'job'
    ), disks as (
      select "serviceId", "environmentId",
        coalesce(execution->>'retainedVolumeId',execution->>'volumeId',"requestId"::text) as volume,
        max((hardware->>'storageBytes')::bigint) as bytes
      from "ResourceStarts"
      where "ownerId"=${ownerId} and workload in ('frontend','backend','database')
        and execution->>'postgresDataRemoved' is distinct from 'true'
        and (state='recovery' or (state='released' and execution->>'retainedVolumeId' is not null)
          or (workload in ('frontend','backend') and release is not null
            and release->'resume' is null
            and (state='reserved' or "requestId"=${candidate}::uuid)))
      group by "serviceId","environmentId",volume
    )
    select coalesce((select sum(bytes) from disks),0)
      + coalesce((select sum(c.bytes) from choices c
          where not exists (select 1 from disks d where d."serviceId"=c.id
            and d."environmentId"=c.environment and d.bytes=c.bytes)),0)
      + coalesce((select sum("dataBytes") from "NodeOccupancy" where "ownerId"=${ownerId}),0)
      + coalesce((select sum((hardware->>'storageBytes')::bigint) from "ResourceStarts"
          where "ownerId"=${ownerId} and workload='database' and state='recovery'
            and execution->'postgresRestore'->>'state'='fencing'),0) as bytes
  `);
  const total = usage.rows[0];
  if (!total) throw new Error("Storage totals unavailable");
  return BigInt(total.bytes);
}

export async function queueUsage(
  tx: Transaction,
  ownerId: string,
  returningRunId?: string,
) {
  const [usage] = await tx
    .select({
      plan: effectivePlan,
      count: sql<number>`count(${runs.runId})::int`,
      bytes: sql<number>`coalesce(sum(${runs.payloadBytes}),0)`.mapWith(Number),
    })
    .from(accounts)
    .leftJoin(
      runs,
      and(
        eq(runs.ownerId, accounts.ownerId),
        // A checkpoint can convert an existing retry reservation into a
        // wait. Exclude its own slot before charging it once below.
        returningRunId ? sql`${runs.runId} <> ${returningRunId}` : undefined,
        sql`(${runs.state} = 'queued' or ${runs.hookState} in ('queued','running') or (
          ${runs.state} = 'running' and (
            ${runs.hooks} is not null or ${runs.retryLimit} > (
              select count(*) from "TaskAttempts" a
              where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
                and a.decision='retry'
            ) or exists (
              select 1 from "TaskAttempts" a
              join "TaskCheckpoints" c using ("ownerId","runId",number)
              where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
                and a."finishedAt" is null
            )
          )
        ))`,
      ),
    )
    .where(eq(accounts.ownerId, ownerId))
    .groupBy(accounts.ownerId);
  return usage;
}
