import "server-only";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  TaskRuns as runs,
  TaskAttempts as attempts,
  ResourceStarts as starts,
  TaskResults as results,
} from "@repo/database/schema";
import { inputExpired } from "./job-releases";
import { ProjectUnavailable } from "./project-definitions";
import { lockTaskService } from "./task-release-pins";

// Keep up to 16 MB of customer JSON out of the polling status response.
export const readTaskResult = Effect.fn("readTaskResult")(function* (
  ownerId: string,
  runId: string,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const key = and(
          eq(runs.ownerId, ownerId),
          eq(runs.runId, runId),
          eq(runs.state, "terminal"),
        );
        const [target] = await tx
          .select({
            ownerId: runs.ownerId,
            projectId: runs.projectId,
            environmentId: runs.environmentId,
            serviceId: runs.serviceId,
          })
          .from(runs)
          .where(key);
        if (!target) throw new ProjectUnavailable();
        await lockTaskService(tx, target);
        const [saved] = await tx
          .select({ result: results.result })
          .from(runs)
          .innerJoin(
            results,
            and(
              eq(results.ownerId, runs.ownerId),
              eq(results.runId, runs.runId),
            ),
          )
          .innerJoin(
            attempts,
            and(
              eq(attempts.ownerId, runs.ownerId),
              eq(attempts.runId, runs.runId),
              eq(attempts.outcome, "succeeded"),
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
              sql`${starts.execution}->>'taskOutcome'='succeeded'
            and ${starts.execution}->>'executionId'=${results.executionId}::text
            and (${starts.execution}->>'generation')::int=${results.generation}`,
            ),
          )
          .where(and(key, sql`not (${inputExpired})`));
        if (!saved) throw new ProjectUnavailable();
        return saved.result;
      }),
    catch: () => new ProjectUnavailable(),
  });
});
