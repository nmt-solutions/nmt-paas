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
  ne,
  sql,
} from "@repo/database/drizzle-orm";
import {
  Projects,
  ProjectServices as services,
  NodeOccupancy,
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
  excludeService?: string,
) {
  // Active choices already include stopped services. Count separate retained
  // volumes as well as quarantined data on retired services and projects.
  const [choices] = await tx
    .select({
      bytes: sql<string>`coalesce(sum((${services.hardware}->>'storageBytes')::bigint),0)`,
    })
    .from(services)
    .innerJoin(Projects, eq(Projects.id, services.projectId))
    .where(
      and(
        eq(Projects.userId, ownerId),
        eq(Projects.resourceStatus, "active"),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        excludeService ? ne(services.id, excludeService) : undefined,
        ne(services.kind, "job"),
      ),
    );
  const [retained] = await tx
    .select({ bytes: sql<string>`coalesce(sum(${NodeOccupancy.dataBytes}),0)` })
    .from(NodeOccupancy)
    .where(eq(NodeOccupancy.ownerId, ownerId));
  // A restarted guest can have several cleanup receipts for the same
  // volume. Count it once, even after the active project choice is gone.
  const volume = sql<string>`coalesce(${starts.execution}->>'retainedVolumeId',
    ${starts.execution}->>'volumeId',${starts.requestId}::text)`;
  const detached = tx
    .selectDistinctOn([volume], {
      bytes: sql<string>`(${starts.allocation}->>'dataBytes')::bigint`.as(
        "dataBytes",
      ),
    })
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, ownerId),
        sql`${starts.execution}->>'postgresDataRemoved' is distinct from 'true'`,
        sql`(${starts.state}='recovery' or (${starts.state}='released'
        and ${starts.execution}->>'retainedVolumeId' is not null))`,
        sql`not exists (select 1 from ${Projects} join ${services}
          on ${services.projectId} = ${Projects.id}
          where ${Projects.id} = ${starts.projectId}
          and ${Projects.userId} = ${ownerId} and ${Projects.resourceStatus} = 'active'
          and ${services.id} = ${starts.serviceId} and ${services.createdBy} = ${ownerId}
          and ${services.retirement} is null)`,
      ),
    )
    .as("detached");
  const [unassigned] = await tx
    .select({
      bytes: sql<string>`coalesce(sum(${detached.bytes}),0)`,
    })
    .from(detached);
  // Each restore adds one physical volume beyond the active service choice.
  // During detach the source holds the second disk. After issue, the target
  // records it even on failure. Retirement already counts each detached disk.
  const pendingDisk = sql`${starts.state}='recovery' and ${starts.execution}->'postgresRestore'->>'state'='fencing'`;
  const extraDisk = sql`${starts.execution}->'postgresOrigin' is not null
    and ${Projects.resourceStatus}='active' and ${services.retirement} is null
    and ${Projects.userId}=${ownerId} and ${services.createdBy}=${ownerId}`;
  const [copies] = await tx
    .select({
      bytes: sql<string>`coalesce(sum((${starts.hardware}->>'storageBytes')::bigint *
        ((case when ${pendingDisk} then 1 else 0 end) +
         (case when ${extraDisk} then 1 else 0 end))),0)`,
    })
    .from(starts)
    .innerJoin(services, eq(services.id, starts.serviceId))
    .innerJoin(Projects, eq(Projects.id, starts.projectId))
    .where(and(eq(starts.ownerId, ownerId), eq(starts.workload, "database")));
  if (!choices || !retained || !unassigned || !copies) {
    throw new Error("Storage totals unavailable");
  }

  return (
    BigInt(choices.bytes) +
    BigInt(copies.bytes) +
    BigInt(retained.bytes) +
    BigInt(unassigned.bytes)
  );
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
