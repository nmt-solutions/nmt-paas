import "server-only";
import { isDeepStrictEqual } from "node:util";
import type { database } from "@repo/database";
import {
  aliasedTable,
  and,
  desc,
  eq,
  inArray,
  lt,
  sql,
} from "@repo/database/drizzle-orm";
import {
  JobReleases as releases,
  JobReviewEmailOutbox,
  OwnerNotices,
  TaskRuns as runs,
  TaskSchedules as schedules,
  TaskAttempts as attempts,
  TaskReleasePins as pins,
  ResourceStarts as starts,
  type ApiChange,
  type ProjectServices,
} from "@repo/database/schema";
import { bindJobApi, jobApi } from "./job-api";
import { jobSettingsScope } from "./job-settings";
import { readyDependencies } from "./source-releases";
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

// A run can wait 10,000 times. Page by immutable attempt number so a new
// execution cannot shift older entries or load their JSON into the stream.
export function taskHistory(before?: number) {
  const end = before ?? sql`${attempts.number} + 1`;
  // Drizzle drops column qualifiers in a single-table projection. Explicit
  // outer references keep the page correlated even without the list joins.
  return sql<TimelineEntry[]>`coalesce((
    select json_agg(json_build_object(
      'number', a.number, 'startedAt', a."startedAt", 'finishedAt', a."finishedAt",
      'outcome', a.outcome, 'decision', a.decision, 'retryAt', a."retryAt",
      'resumeAt', c."resumeAt"
    ) order by a.number) from "TaskAttempts" a
    left join "TaskCheckpoints" c using ("ownerId","runId",number)
    where a."ownerId"="TaskRuns"."ownerId" and a."runId"="TaskRuns"."runId"
      and a."hookNumber" is null
      and a.number >= (${end})::integer - 12 and a.number < (${end})::integer
  ), '[]'::json)`;
}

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

export async function recentTaskRuns(
  tx: Tx,
  scope: Scope,
  { before, runId }: { before?: string; runId?: string } = {},
) {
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
  const build = aliasedTable(starts, "pinnedBuild");
  const review = sql`${build.release}->'compatibilityHold'`;
  const dependencies = await readyDependencies(tx, scope);
  const hold = sql`case when ${review} is not null then 'compatibility'
    when ${computeExhaustedFor(runs.ownerId)} then 'allowance'
    when coalesce(${build.release}->'apiDependencies','{}'::jsonb)
      is distinct from ${JSON.stringify(dependencies)}::jsonb then 'dependency' end`;
  return tx
    .select({
      id: runs.runId,
      taskId: pins.taskId,
      version: releases.version,
      externalChange: sql<boolean>`${review}->>'externalChange' is not null`,
      apiChange: sql<ApiChange | null>`${review}->'apiChange'`,
      heldByVersion: sql<
        number | null
      >`(${review}->'jobRelease'->>'version')::integer`,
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
      hookHold: sql<"compatibility" | "allowance" | "dependency" | null>`case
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
      retryHold: sql<"compatibility" | "allowance" | "dependency" | null>`case
        when ${runs.state}='queued' and ${beforeDeadline} then
          ${hold}
        end`,
      attempts: taskHistory(),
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
      build,
      and(
        eq(build.ownerId, runs.ownerId),
        eq(build.requestId, pins.releaseId),
        eq(build.serviceId, runs.serviceId),
        eq(build.projectId, runs.projectId),
        eq(build.environmentId, runs.environmentId),
        eq(build.workload, "build"),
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
        runId ? eq(runs.runId, runId) : undefined,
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
    .select({
      release: releases,
      held,
      imageFenced: sql<boolean>`${starts.release}->'imageCleanup' is not null`,
    })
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
  return (
    row && { ...row.release, held: row.held, imageFenced: row.imageFenced }
  );
}

// Include running guests because their signed stop can still queue a retry,
// checkpoint resume or hook. Only future assignments consult the hold.
async function holdOlderRuns(tx: Tx, build: Start, version: number) {
  const { ownerId, projectId, environmentId, serviceId, requestId } = build;
  const affected = tx
    .select({ releaseId: pins.releaseId })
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
        eq(releases.serviceId, serviceId),
        lt(releases.version, version),
      ),
    )
    .where(
      and(
        eq(runs.ownerId, ownerId),
        eq(runs.projectId, projectId),
        eq(runs.environmentId, environmentId),
        eq(runs.serviceId, serviceId),
        sql`(${runs.state} <> 'terminal' or ${runs.hookState} in ('queued', 'running'))`,
        sql`${runs.deadline} > statement_timestamp() and not (${inputExpired})`,
      ),
    );

  const heldReleases = await tx
    .update(starts)
    .set({
      release: sql`jsonb_set(${starts.release}, '{compatibilityHold}',
        coalesce(${starts.release}->'compatibilityHold', '{}'::jsonb) || jsonb_build_object(
        'id', gen_random_uuid(),
        'jobRelease', jsonb_build_object('releaseId', ${requestId}::uuid, 'version', ${version}::integer),
        'dependencies', coalesce(${starts.release}->'apiDependencies', '{}'::jsonb)
          || coalesce(${starts.release}->'compatibilityHold'->'dependencies', '{}'::jsonb)
      ))`,
    })
    .where(
      and(
        eq(starts.ownerId, ownerId),
        eq(starts.projectId, projectId),
        eq(starts.environmentId, environmentId),
        eq(starts.serviceId, serviceId),
        eq(starts.workload, "build"),
        eq(starts.state, "released"),
        inArray(starts.requestId, affected),
      ),
    )
    .returning({ id: starts.requestId });

  if (heldReleases.length) {
    await tx.insert(JobReviewEmailOutbox).values({
      ownerId,
      releaseId: requestId,
      heldReleaseIds: heldReleases.map((item) => item.id),
    });
  }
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
    !!release.imageCleanup ||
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
  const version = (previous?.version ?? 0) + 1;
  const [published] = await tx
    .insert(releases)
    .values({
      ownerId,
      releaseId: requestId,
      serviceId,
      version,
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
    })
    .onConflictDoNothing({ target: [releases.ownerId, releases.releaseId] })
    .returning({ id: releases.releaseId });
  if (!published) return;
  if (service.jobApi?.linked) {
    const api = await jobApi(tx, service, environmentId);
    if (api?.linked) await bindJobApi(tx, service, api, requestId);
  }
  if (previous) await holdOlderRuns(tx, build, version);
  await tx
    .insert(OwnerNotices)
    .values({ ownerId, requestId, event: "published" });
}
