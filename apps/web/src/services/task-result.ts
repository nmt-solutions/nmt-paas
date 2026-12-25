import "server-only";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  Artifacts,
  type Execution,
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
import { releaseBytes, TransferLimit } from "./public-transfer";
import { jobApi } from "./job-api";
import {
  inputExpired,
  recentTaskRuns,
  releaseBuild,
  taskHistory,
} from "./job-releases";
import { ProjectUnavailable } from "./project-definitions";
import { planTerms } from "./platform-catalog";
import { decodeTaskJson } from "./task-checkpoints";
import { jobCompatibility } from "./source-releases";
import { lockRunService, type RunTarget } from "./task-release-pins";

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
async function runLog(
  tx: Parameters<Parameters<typeof database.transaction>[0]>[0],
  target: RunTarget,
  run: Run,
  timing: {
    acceptedAt: Date;
    cancelRequestedAt: Date | null;
    terminalAt: Date | null;
    now: number;
    retentionDays: number;
  },
) {
  const entries: { at: number; message: string }[] = [];
  let expiredLogs = false;
  const cutoff = timing.now - timing.retentionDays * 86400000;
  function record(time: Date, message: string, retained = false) {
    const at = DateTime.toEpochMillis(DateTime.makeUnsafe(time));
    if (retained || at > cutoff) entries.push({ at, message });
  }
  record(timing.acceptedAt, "Run accepted");
  if (timing.cancelRequestedAt)
    record(timing.cancelRequestedAt, "Cancellation requested");

  // Each attempt, including a hook, has its own plan and confirmed stop.
  // A long execution must keep its start event until the whole log expires.
  const history = await tx
    .select({
      number: attempts.number,
      hook: attempts.hookNumber,
      startedAt: attempts.startedAt,
      finishedAt: attempts.finishedAt,
      outcome: attempts.outcome,
      plan: starts.plan,
      summary: sql<Execution["taskLog"] | null>`${starts.execution}->'taskLog'`,
    })
    .from(attempts)
    .innerJoin(
      starts,
      and(
        eq(starts.ownerId, attempts.ownerId),
        eq(starts.requestId, attempts.requestId),
      ),
    )
    .where(
      and(
        eq(attempts.ownerId, target.ownerId),
        eq(attempts.runId, target.runId),
        eq(starts.projectId, target.projectId),
        eq(starts.environmentId, target.environmentId),
        eq(starts.serviceId, target.serviceId),
      ),
    )
    .orderBy(desc(attempts.number))
    .limit(15);
  for (const attempt of history.reverse()) {
    const days = planTerms(attempt.plan).logRetentionDays;
    if (
      attempt.finishedAt &&
      attempt.finishedAt.getTime() + days * 86400000 <= timing.now
    ) {
      expiredLogs = true;
      continue;
    }
    const name = attempt.hook
      ? `Hook attempt ${attempt.hook}`
      : `Attempt ${attempt.number}`;
    record(attempt.startedAt, name + " started", true);
    if (!attempt.finishedAt || !attempt.outcome) continue;
    if (typeof attempt.summary === "string") {
      record(attempt.finishedAt, attempt.summary, true);
    } else if (attempt.summary) {
      const reason =
        attempt.summary.skipped === "data"
          ? "Task data not saved"
          : "Log skipped";
      record(attempt.finishedAt, reason + " · Storage full", true);
    }
    const outcome =
      attempt.outcome === "checkpointed"
        ? " · Checkpoint saved"
        : " " + attempt.outcome;
    record(attempt.finishedAt, name + outcome + " · Hardware released", true);
  }

  if (timing.terminalAt) {
    record(
      timing.terminalAt,
      run.status === "cancelled" ? "Run cancelled" : "Run ended",
    );
  }
  // Replace this small window on reconnect. Nothing accumulates per client.
  return { log: entries.sort((a, b) => a.at - b.at).slice(-32), expiredLogs };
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
            retentionDays: runs.retentionDays,
            now: sql<number>`extract(epoch from statement_timestamp()) * 1000`.mapWith(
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
          ...(await runLog(tx, target, run, pin)),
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
  type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
  const lookup = async (tx: Tx) => {
    const key = and(
      eq(runs.ownerId, ownerId),
      eq(runs.runId, runId),
      checkpoint ? undefined : eq(runs.state, "terminal"),
    );
    const target = await lockRunService(tx, ownerId, runId);
    const [saved] = await tx
      .select({
        result: checkpoint ? checkpoints.progress : results.result,
        plan: starts.plan,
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
          checkpoint ? eq(checkpoints.number, checkpointNumber) : undefined,
        ),
      )
      .innerJoin(
        attempts,
        and(
          eq(attempts.ownerId, runs.ownerId),
          eq(attempts.runId, runs.runId),
          eq(attempts.outcome, outcome),
          checkpoint ? eq(attempts.number, checkpoints.number) : undefined,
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

    if (saved.result !== null) {
      if (checkpoint)
        decodeTaskJson(saved.result, planTerms(saved.plan).maxCheckpointBytes);
      return { target, saved, file: null };
    }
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
    return { target, saved, file };
  };

  const { target, saved, file } = yield* Effect.tryPromise({
    try: () => database.transaction(lookup),
    catch: () => new ProjectUnavailable(),
  });
  let data = saved.result;
  if (file) {
    const content = yield* Effect.gen(function* () {
      const store = yield* ArtifactStore;
      return yield* joinedRequest({
        try: (signal) => store.read(file, signal),
        catch: () => new ProjectUnavailable(),
      });
    }).pipe(
      Effect.provide(ArtifactStore.layer),
      Effect.mapError(() => new ProjectUnavailable()),
    );
    data = content.toString("utf8");
  }
  if (data === null) return yield* new ProjectUnavailable();

  // tRPC returns the whole JSON value at once. Charge the UTF-8 customer
  // payload once, with fresh authority after storage I/O and any rate wait.
  async function authorize(tx: Tx) {
    const current = await lookup(tx);
    if (
      current.saved.executionId !== saved.executionId ||
      current.saved.generation !== saved.generation ||
      current.saved.result !== saved.result ||
      current.file?.id !== file?.id
    ) {
      throw new ProjectUnavailable();
    }
  }
  yield* releaseBytes(
    database,
    target,
    authorize,
    Buffer.byteLength(data),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof TransferLimit ? error : new ProjectUnavailable(),
    ),
  );
  return data;
});
