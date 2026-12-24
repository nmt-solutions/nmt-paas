import "server-only";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  TaskRuns as runs,
  TaskAttempts as attempts,
  ResourceStarts as starts,
  TaskResults as results,
  TaskCheckpoints as checkpoints,
} from "@repo/database/schema";
import { inputExpired, recentTaskRuns } from "./job-releases";
import { ProjectUnavailable } from "./project-definitions";
import { lockRunService } from "./task-release-pins";

export const olderTaskRuns = Effect.fn("olderTaskRuns")(function* (
  ownerId: string,
  before: string,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const target = await lockRunService(tx, ownerId, before);
        return recentTaskRuns(tx, target, before);
      }),
    catch: () => new ProjectUnavailable(),
  });
});

// Keep up to 16 MB of customer JSON out of the polling status response.
export const readTaskResult = Effect.fn("readTaskResult")(function* (
  ownerId: string,
  runId: string,
  checkpointNumber?: number,
) {
  const checkpoint = checkpointNumber !== undefined;
  const source = checkpoint ? checkpoints : results;
  const outcome = checkpoint ? "checkpointed" : "succeeded";
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const key = and(
          eq(runs.ownerId, ownerId),
          eq(runs.runId, runId),
          checkpoint ? undefined : eq(runs.state, "terminal"),
        );
        await lockRunService(tx, ownerId, runId);
        const [saved] = await tx
          .select({
            result: checkpoint ? checkpoints.progress : results.result,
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
        return saved.result;
      }),
    catch: () => new ProjectUnavailable(),
  });
});
