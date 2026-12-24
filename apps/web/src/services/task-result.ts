import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  Artifacts,
  TaskRuns as runs,
  TaskAttempts as attempts,
  ResourceStarts as starts,
  TaskResults as results,
  TaskCheckpoints as checkpoints,
  TaskReleasePins as pins,
  JobReleases as releases,
  ProjectServices as services,
} from "@repo/database/schema";
import { ArtifactStore } from "./artifact-store";
import { recordDownload } from "./artifacts";
import { lockAccountPlan } from "./account";
import { jobApi } from "./job-api";
import {
  inputExpired,
  recentTaskRuns,
  releaseBuild,
  taskHistory,
} from "./job-releases";
import { ProjectUnavailable } from "./project-definitions";
import { jobCompatibility } from "./source-releases";
import { lockRunService } from "./task-release-pins";

export const olderTaskRuns = Effect.fn("olderTaskRuns")(function* (
  ownerId: string,
  before: string,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const target = await lockRunService(tx, ownerId, before);
        return recentTaskRuns(tx, target, { before });
      }),
    catch: () => new ProjectUnavailable(),
  });
});

type Run = Awaited<ReturnType<typeof recentTaskRuns>>[number];

export const earlierTaskAttempts = Effect.fn("earlierTaskAttempts")(function* (
  ownerId: string,
  { runId, before }: { runId: string; before: number },
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await lockRunService(tx, ownerId, runId);
        const [page] = await tx
          .select({ attempts: taskHistory(before) })
          .from(runs)
          .where(and(eq(runs.ownerId, ownerId), eq(runs.runId, runId)));
        if (!page) throw new ProjectUnavailable();
        return page.attempts;
      }),
    catch: () => new ProjectUnavailable(),
  });
});

// Derive the log only from durable platform events. Guest output can contain
// credentials, inputs and exception text, even on a successful attempt.
function runLog(
  run: Run,
  timing: {
    acceptedAt: Date;
    cancelRequestedAt: Date | null;
    terminalAt: Date | null;
    logCutoff: number;
  },
) {
  const entries: { at: number; message: string }[] = [];
  function record(time: Date | string, message: string) {
    const at = DateTime.toEpochMillis(DateTime.makeUnsafe(time));
    if (at > timing.logCutoff) entries.push({ at, message });
  }
  record(timing.acceptedAt, "Run accepted");
  if (timing.cancelRequestedAt)
    record(timing.cancelRequestedAt, "Cancellation requested");

  function history(attempts: Run["attempts"], label: string) {
    for (const attempt of attempts) {
      const name = `${label} ${attempt.number}`;
      record(attempt.startedAt, name + " started");
      if (!attempt.finishedAt || !attempt.outcome) continue;
      const outcome =
        attempt.outcome === "checkpointed"
          ? " · Checkpoint saved"
          : " " + attempt.outcome;
      record(attempt.finishedAt, name + outcome + " · Hardware released");
    }
  }

  history(run.attempts, "Attempt");
  history(run.hookAttempts, "Hook attempt");
  if (timing.terminalAt) {
    record(
      timing.terminalAt,
      run.status === "cancelled" ? "Run cancelled" : "Run ended",
    );
  }
  // Replace this small window on reconnect. Nothing accumulates per client.
  return entries.sort((a, b) => a.at - b.at).slice(-32);
}

export const inspectTaskRun = Effect.fn("inspectTaskRun")(function* (
  ownerId: string,
  runId: string,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '5s'`);
        const target = await lockRunService(tx, ownerId, runId);
        const [run] = await recentTaskRuns(tx, target, { runId });
        if (!run) throw new ProjectUnavailable();
        const [pin] = await tx
          .select({
            service: services,
            release: starts.release,
            releaseId: pins.releaseId,
            apiAtAcceptance: pins.apiAtAcceptance,
            acceptedAt: runs.acceptedAt,
            cancelRequestedAt: runs.cancelRequestedAt,
            terminalAt: runs.terminalAt,
            // Catalog 2026-11-07.3 pins the same number of days for logs
            // and task data. Logs age per event, including during waits.
            logCutoff: sql<number>`extract(epoch from (statement_timestamp() -
              ${runs.retentionDays} * interval '24 hours')) * 1000`.mapWith(
              Number,
            ),
            commit: sql<string>`${releases.implementation}->>'commit'`,
          })
          .from(pins)
          .innerJoin(
            runs,
            and(eq(runs.ownerId, pins.ownerId), eq(runs.runId, pins.runId)),
          )
          .innerJoin(
            releases,
            and(
              eq(releases.ownerId, pins.ownerId),
              eq(releases.releaseId, pins.releaseId),
              eq(releases.serviceId, target.serviceId),
            ),
          )
          .innerJoin(starts, releaseBuild)
          .innerJoin(services, eq(services.id, starts.serviceId))
          .where(
            and(
              eq(pins.ownerId, ownerId),
              eq(pins.runId, runId),
              eq(starts.projectId, target.projectId),
              eq(starts.environmentId, target.environmentId),
              eq(starts.workload, "build"),
              eq(starts.state, "released"),
              sql`${starts.release}->>'id' = ${starts.requestId}::text`,
            ),
          );
        if (!pin) throw new ProjectUnavailable();
        const api = await jobApi(tx, pin.service, target.environmentId);
        const build = {
          ...target,
          requestId: pin.releaseId,
          release: pin.release,
        };
        return {
          ...run,
          service: pin.service.name,
          acceptedAt: pin.acceptedAt,
          log: runLog(run, pin),
          releaseId: pin.releaseId,
          commit: pin.commit,
          apiAtAcceptance: pin.apiAtAcceptance,
          compatibility: jobCompatibility(build, pin.service, api),
        };
      }),
    catch: () => new ProjectUnavailable(),
  });
});

export type TaskInspection = Effect.Success<ReturnType<typeof inspectTaskRun>>;

// Keep up to 16 MB of customer JSON out of the polling status response.
export const readTaskResult = Effect.fn("readTaskResult")(function* (
  ownerId: string,
  runId: string,
  checkpointNumber?: number,
) {
  const checkpoint = checkpointNumber !== undefined;
  const source = checkpoint ? checkpoints : results;
  const outcome = checkpoint ? "checkpointed" : "succeeded";
  const lookup = (verifiedId?: string) =>
    Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const key = and(
            eq(runs.ownerId, ownerId),
            eq(runs.runId, runId),
            checkpoint ? undefined : eq(runs.state, "terminal"),
          );
          const target = await lockRunService(tx, ownerId, runId);
          const [saved] = await tx
            .select({
              result: checkpoint ? checkpoints.progress : results.result,
              artifactId: checkpoint ? sql<null>`null` : results.artifactId,
              executionId: source.executionId,
              generation: source.generation,
            })
            .from(runs)
            .innerJoin(
              source,
              and(
                eq(source.ownerId, runs.ownerId),
                eq(source.runId, runs.runId),
                checkpoint
                  ? eq(checkpoints.number, checkpointNumber)
                  : undefined,
              ),
            )
            .innerJoin(
              attempts,
              and(
                eq(attempts.ownerId, runs.ownerId),
                eq(attempts.runId, runs.runId),
                eq(attempts.outcome, outcome),
                checkpoint
                  ? eq(attempts.number, checkpoints.number)
                  : undefined,
              ),
            )
            .innerJoin(
              starts,
              and(
                eq(starts.ownerId, runs.ownerId),
                eq(starts.requestId, attempts.requestId),
                eq(starts.serviceId, runs.serviceId),
                eq(starts.projectId, runs.projectId),
                eq(starts.environmentId, runs.environmentId),
                eq(starts.workload, "task-attempt"),
                eq(starts.state, "released"),
                sql`${starts.execution}->>'taskOutcome'=${outcome}
            and ${starts.execution}->>'executionId'=${source.executionId}::text
            and (${starts.execution}->>'generation')::int=${source.generation}`,
              ),
            )
            .where(and(key, sql`not (${inputExpired})`));
          if (!saved) throw new ProjectUnavailable();

          if (saved.result !== null) return saved.result;
          if (!saved.artifactId) throw new ProjectUnavailable();
          const [file] = await tx
            .select()
            .from(Artifacts)
            .where(
              and(
                eq(Artifacts.id, saved.artifactId),
                eq(Artifacts.ownerId, ownerId),
                eq(Artifacts.runId, runId),
                eq(Artifacts.state, "ready"),
                eq(Artifacts.serviceId, target.serviceId),
                eq(Artifacts.projectId, target.projectId),
                eq(Artifacts.environmentId, target.environmentId),
                eq(Artifacts.executionId, saved.executionId),
                eq(Artifacts.generation, saved.generation),
              ),
            );
          if (!file) throw new ProjectUnavailable();
          if (verifiedId) {
            if (verifiedId !== file.id) throw new ProjectUnavailable();
            const { terms } = await lockAccountPlan(tx, ownerId);
            await recordDownload(tx, file, terms.monthlyPublicEgressBytes);
          }
          return file;
        }),
      catch: () => new ProjectUnavailable(),
    });
  const saved = yield* lookup();
  if (typeof saved === "string") return saved;
  const data = yield* Effect.gen(function* () {
    const store = yield* ArtifactStore;
    return yield* Effect.tryPromise(() => store.read(saved));
  }).pipe(
    Effect.provide(ArtifactStore.layer),
    Effect.mapError(() => new ProjectUnavailable()),
  );
  // Recheck the exact released attempt and retention after storage I/O.
  yield* lookup(saved.id);
  return data.toString("utf8");
});
