import "server-only";
import { isDeepStrictEqual } from "node:util";
import type { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  JobReleases as releases,
  TaskRuns as runs,
  TaskSchedules as schedules,
  TaskAttempts as attempts,
  TaskReleasePins as pins,
  ResourceStarts as starts,
  type ProjectServices,
} from "@repo/database/schema";
import { jobSettingsScope } from "./job-settings";
import { catalog } from "./platform-catalog";
import {
  checkStatus,
  computeExhausted,
  computeExhaustedFor,
} from "./resource-starts";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;
type Scope = Pick<
  Start,
  "ownerId" | "projectId" | "environmentId" | "serviceId"
>;

export const releaseBuild = and(
  eq(releases.ownerId, starts.ownerId),
  eq(releases.releaseId, starts.requestId),
  eq(releases.serviceId, starts.serviceId),
);

export const held = sql<boolean>`${starts.release}->'compatibilityHold' is not null`;

// The terminal retention clock is independent of physical collection.
const inputExpiresAt = sql`${runs.terminalAt} + ${runs.retentionDays} * interval '24 hours'`;
export const inputExpired = sql<boolean>`${runs.payload} IS NULL OR
  (${runs.terminalAt} IS NOT NULL AND ${inputExpiresAt} <= clock_timestamp())`;

type Attempt = typeof attempts.$inferSelect;
type TimelineEntry = Pick<Attempt, "number" | "outcome" | "decision"> & {
  startedAt: string;
  finishedAt: string | null;
  retryAt: string | null;
  resumeAt: string | null;
};

export function serviceSchedules(tx: Tx, scope: Scope) {
  return tx
    .select({
      id: schedules.id,
      taskId: schedules.taskId,
      intervalMinutes: schedules.intervalMinutes,
      nextAt: schedules.nextAt,
      lastSkipped: schedules.lastSkipped,
    })
    .from(schedules)
    .where(
      and(
        eq(schedules.ownerId, scope.ownerId),
        eq(schedules.projectId, scope.projectId),
        eq(schedules.environmentId, scope.environmentId),
        eq(schedules.serviceId, scope.serviceId),
      ),
    )
    .orderBy(schedules.createdAt, schedules.id);
}

export function recentTaskRuns(tx: Tx, scope: Scope, before?: string) {
  const confirmationMs =
    catalog.executionDefaults.hardKillConfirmationTimeoutSeconds * 1000;
  // The next outbox sweep may be delayed. Use one instant for both the
  // status and available actions, including during a worker outage.
  const beforeDeadline = sql`${runs.deadline} > statement_timestamp()`;
  // A worker can crash with a stop in flight. Report the same timeout for
  // the task and its hook without waiting for a worker to flag the lost reply.
  const stopUnconfirmed = sql<boolean>`(
    ${starts.execution}->>'taskStopUnconfirmed'='true' or
    (${starts.execution}->>'taskGraceUntil')::bigint + ${confirmationMs}::bigint
      <= extract(epoch from statement_timestamp()) * 1000
  )`;
  const hold = sql`case when exists (
    select 1 from "ResourceStarts" build
    where build."ownerId"=${runs.ownerId} and build."requestId"=${pins.releaseId}
      and build.release->'compatibilityHold' is not null
    ) then 'compatibility'
    when ${computeExhaustedFor(runs.ownerId)} then 'allowance' end`;
  return tx
    .select({
      id: runs.runId,
      taskId: pins.taskId,
      version: releases.version,
      deadline: runs.deadline,
      scheduledFor: runs.scheduledFor,
      state: runs.state,
      // A hook has a separate reservation. The task's signed receipt must
      // never make an uncertain hook stop look complete.
      hookState: sql<
        | typeof runs.$inferSelect.hookState
        | "starting"
        | "finishing"
        | "recovery"
      >`
        case when ${runs.hookState}='queued' and (not (${beforeDeadline}) or ${inputExpired}) then 'expired'
        when ${runs.hookState}='running' then coalesce((
          select case
            when ${checkStatus.unavailable} or ${stopUnconfirmed}
              or (${starts.execution}->>'state'='unknown' and ${starts.execution}->>'pending'='false')
              then 'recovery'
            when ${starts.execution}->>'taskOutcome' is not null then 'finishing'
            when ${starts.execution}->>'pending'='true' and ${starts.execution}->>'heartbeatAt' is null then 'starting'
            when ${checkStatus.expiredCheck} then 'recovery'
            else 'running' end
          from ${starts} join "TaskAttempts" a using ("ownerId","requestId")
          where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
            and a."hookNumber" is not null and a."finishedAt" is null
            and ${starts.workload}='customer-hook-attempt'
            and ${starts.projectId}=${runs.projectId} and ${starts.serviceId}=${runs.serviceId}
            and ${starts.environmentId}=${runs.environmentId}
        ), 'recovery')
        else ${runs.hookState} end`,
      hookHold: sql<"compatibility" | "allowance" | null>`case
        when ${runs.hookState}='queued' and ${beforeDeadline} and not (${inputExpired}) then ${hold}
        end`,
      hookAttempts: sql<TimelineEntry[]>`coalesce((
        select json_agg(json_build_object(
          'number', a."hookNumber", 'startedAt', a."startedAt", 'finishedAt', a."finishedAt",
          'outcome', a.outcome, 'decision', a.decision, 'retryAt', a."retryAt", 'resumeAt', null
        ) order by a."hookNumber") from "TaskAttempts" a
        where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
          and a."hookNumber" is not null
      ), '[]'::json)`,
      // A guest waiting for its first assignment has no verifier either.
      // Only report revocation once a cleanup decision has committed.
      accessRevoked: sql<boolean>`${runs.state} = 'running'
        and ${starts.execution}->>'taskVerifier' is null
        and (${starts.execution}->>'taskOutcome' is not null
          or ${starts.execution}->>'taskGraceUntil' is not null)`,
      retryingCleanup: sql<boolean>`${runs.state} = 'running'
        and ${starts.execution}->>'taskStopUnconfirmed' is not distinct from 'true'
        and not (${checkStatus.unavailable})`,
      canCancel: sql<boolean>`${runs.state} <> 'terminal'
        and ${runs.cancelRequestedAt} is null and ${beforeDeadline}
        and ${starts.execution}->>'taskOutcome' is distinct from 'succeeded'`,
      retryLimit: runs.retryLimit,
      retryHold: sql<"compatibility" | "allowance" | null>`case
        when ${runs.state}='queued' and ${beforeDeadline} and ${attempts.decision} in ('retry','resume') then
          ${hold}
        end`,
      // A run can wait 10,000 times. Bound the polling response and load
      // customer progress separately, only when the owner asks for it.
      attempts: sql<TimelineEntry[]>`coalesce((
        select json_agg(json_build_object(
          'number', a.number, 'startedAt', a."startedAt", 'finishedAt', a."finishedAt",
          'outcome', a.outcome, 'decision', a.decision, 'retryAt', a."retryAt",
          'resumeAt', c."resumeAt"
        ) order by a.number) from "TaskAttempts" a
        left join "TaskCheckpoints" c using ("ownerId","runId",number)
        where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
          and a."hookNumber" is null
          and a.number > ${attempts.number} - 12
      ), '[]'::json)`,
      status: sql<
        | "queued"
        | "waiting"
        | "starting"
        | "running"
        | "finishing"
        | "cancelled"
        | "cancelling"
        | "recovery"
        | "interrupted"
        | "succeeded"
        | "failed"
        | "expired"
      >`case
        when ${runs.state}='terminal' and ${runs.cancelRequestedAt} is not null then 'cancelled'
        when ${runs.state}='terminal' and ${attempts.decision} in ('retry','resume','deadline') then 'expired'
        when ${runs.state}='terminal' and ${attempts.decision}='retired' then 'interrupted'
        when ${runs.state}='terminal' then coalesce(${attempts.outcome},'expired')
        when ${runs.state}='queued' and not (${beforeDeadline}) then 'expired'
        when ${runs.state}='queued' and ${attempts.decision}='resume' then 'waiting'
        when ${runs.state}='queued' then 'queued'
        when ${checkStatus.unavailable} or ${stopUnconfirmed} then 'recovery'
        when ${runs.cancelRequestedAt} is not null then
          case when ${starts.execution}->>'stopRequested'='true'
            and ${starts.execution}->>'pending'='false' then 'recovery'
          else 'cancelling' end
        when ${starts.execution}->>'state'='unknown' and ${starts.execution}->>'pending'='false' then 'recovery'
        when ${starts.execution}->>'taskOutcome' is not null then 'finishing'
        when ${starts.execution}->>'pending'='true' and ${starts.execution}->>'heartbeatAt' is null then 'starting'
        when ${checkStatus.expiredCheck} then 'recovery'
        else 'running' end`,
      expired: inputExpired,
      expiresAt: sql<
        string | null
      >`to_char((${inputExpiresAt}) at time zone 'UTC','YYYY-MM-DD HH24:MI "UTC"')`,
    })
    .from(runs)
    .innerJoin(
      pins,
      and(eq(pins.ownerId, runs.ownerId), eq(pins.runId, runs.runId)),
    )
    .innerJoin(
      releases,
      and(
        eq(releases.ownerId, pins.ownerId),
        eq(releases.releaseId, pins.releaseId),
        eq(releases.serviceId, runs.serviceId),
      ),
    )
    .leftJoin(
      attempts,
      and(
        eq(attempts.ownerId, runs.ownerId),
        eq(attempts.runId, runs.runId),
        eq(
          attempts.number,
          sql`(
          select max(a.number) from "TaskAttempts" a
          where a."ownerId"=${runs.ownerId} and a."runId"=${runs.runId}
            and a."hookNumber" is null
        )`,
        ),
      ),
    )
    .leftJoin(
      starts,
      and(
        eq(starts.ownerId, runs.ownerId),
        eq(starts.requestId, attempts.requestId),
        eq(starts.projectId, runs.projectId),
        eq(starts.environmentId, runs.environmentId),
        eq(starts.serviceId, runs.serviceId),
        eq(starts.workload, "task-attempt"),
      ),
    )
    .where(
      and(
        eq(runs.ownerId, scope.ownerId),
        eq(runs.projectId, scope.projectId),
        eq(runs.environmentId, scope.environmentId),
        eq(runs.serviceId, scope.serviceId),
        // Page by the immutable database ordering. New submissions should
        // never push the selected run off a page during cancellation.
        before
          ? sql`(${runs.acceptedAt}, ${runs.runId}) < (
          select r."acceptedAt", r."runId" from "TaskRuns" r
          where r."ownerId" = ${scope.ownerId} and r."runId" = ${before}
            and r."serviceId" = ${scope.serviceId}
        )`
          : undefined,
      ),
    )
    .orderBy(desc(runs.acceptedAt), desc(runs.runId))
    .limit(5);
}

export async function currentJobRelease(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select({ release: releases, held })
    .from(releases)
    .innerJoin(starts, releaseBuild)
    .where(
      and(
        eq(releases.ownerId, scope.ownerId),
        eq(releases.serviceId, scope.serviceId),
        eq(starts.projectId, scope.projectId),
        eq(starts.environmentId, scope.environmentId),
        eq(starts.workload, "build"),
      ),
    )
    .orderBy(desc(releases.version))
    .limit(1);
  return row && { ...row.release, held: row.held };
}

// Called under the project, account and service locks. The broker can finish
// before cleanup or a newer push. Only the signed terminal observation can
// turn its staged task report into the next immutable service version.
export async function publishJobRelease(
  tx: Tx,
  build: Start,
  service: typeof ProjectServices.$inferSelect,
) {
  const { ownerId, requestId, serviceId, environmentId, release, execution } =
    build;
  const proof = release?.provenance;
  const source = service.source;
  if (
    !source ||
    build.workload !== "build" ||
    build.state !== "released" ||
    execution?.state !== "stopped" ||
    !execution.cleanupReceipt ||
    !execution.publication ||
    release?.id !== requestId ||
    !release.buildOnly ||
    !proof?.registration ||
    !proof.archive ||
    proof.outcome !== "published" ||
    !isDeepStrictEqual(proof.receipt, execution.publication) ||
    source.commit !== release.commit ||
    source.repoId !== release.repoId ||
    source.repository !== proof.repository ||
    source.resolvedBranch !== proof.branch ||
    source.rootDirectory !== proof.registration.rootDirectory
  )
    return;

  const [budget] = await tx
    .select({ exhausted: computeExhausted })
    .from(starts)
    .where(and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId)));
  if (!budget || budget.exhausted) return;
  const previous = await currentJobRelease(tx, build);
  await tx.insert(releases).values({
    ownerId,
    releaseId: requestId,
    serviceId,
    version: (previous?.version ?? 0) + 1,
    implementation: {
      repoId: release.repoId,
      installationId: release.installationId,
      repository: proof.repository,
      branch: proof.branch,
      commit: release.commit,
      sourceDigest: release.sourceDigest,
      archive: proof.archive,
      image: execution.publication.image,
      settingsScope: jobSettingsScope(
        service,
        environmentId,
        release.installationId,
        source,
      ),
      registration: proof.registration,
    },
  });
}
