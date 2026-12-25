import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ResourceStarts as starts,
  TaskAttempts as attempts,
  TaskRuns as runs,
  TaskRunOutbox as outbox,
} from "@repo/database/schema";
import { catalog } from "./platform-catalog";
import { ProjectUnavailable } from "./project-definitions";
import { taskKey } from "./task-attempt";
import {
  lockRunService,
  PinUnavailable,
  type RunTarget,
} from "./task-release-pins";

const cancellation = Schema.Struct({
  runId: Schema.String.check(Schema.isUUID()),
});
type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

async function cancelRunning(tx: Tx, target: RunTarget) {
  const { ownerId, runId } = target;
  const [active] = await tx
    .select({ requestId: starts.requestId, execution: starts.execution })
    .from(attempts)
    .innerJoin(
      starts,
      and(
        eq(starts.ownerId, attempts.ownerId),
        eq(starts.requestId, attempts.requestId),
        eq(starts.projectId, target.projectId),
        eq(starts.environmentId, target.environmentId),
        eq(starts.serviceId, target.serviceId),
        eq(starts.workload, "task-attempt"),
        eq(starts.state, "recovery"),
      ),
    )
    .where(
      and(
        eq(attempts.ownerId, ownerId),
        eq(attempts.runId, runId),
        isNull(attempts.finishedAt),
      ),
    )
    .for("update");
  const execution = active?.execution;
  if (!active || !execution?.taskGrant) throw new ProjectUnavailable();
  // A committed result won the race. A pending wait or failure, however,
  // must not create a successor after the owner cancels.
  if (execution.taskOutcome === "succeeded") return;
  const [saved] = await tx
    .update(runs)
    .set({ cancelRequestedAt: sql`statement_timestamp()` })
    .where(
      and(
        taskKey(ownerId, runId),
        sql`statement_timestamp() < ${runs.deadline}`,
      ),
    )
    .returning({ at: runs.cancelRequestedAt });
  if (!saved?.at) return;

  // Revoke guest authority in the same commit as the stop intent. Keep
  // the reservation and the active attempt until signed cleanup arrives.
  const grace = catalog.executionDefaults.taskCancellationGraceSeconds * 1000;
  await tx
    .update(starts)
    .set({
      execution: {
        ...execution,
        taskVerifier: undefined,
        taskGraceUntil: Math.min(
          execution.taskGraceUntil ?? saved.at.getTime() + grace,
          execution.expiresAt,
          execution.leaseExpiresAt,
        ),
      },
    })
    .where(
      and(eq(starts.ownerId, ownerId), eq(starts.requestId, active.requestId)),
    );
}

export const cancelTask = Effect.fn("cancelTask")(function* (
  ownerId: string,
  request: unknown,
) {
  const { runId } = yield* Schema.decodeUnknownEffect(cancellation)(request, {
    onExcessProperty: "error",
  });
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '5s'`);
        const key = taskKey(ownerId, runId);
        // Use the dispatch lock order. Stale console actions still need
        // current ownership, even when this request is a duplicate.
        const target = await lockRunService(tx, ownerId, runId);
        const [run] = await tx
          .select({
            state: runs.state,
            cancelRequestedAt: runs.cancelRequestedAt,
          })
          .from(runs)
          .where(key)
          .for("update");
        if (!run) throw new ProjectUnavailable();
        if (run.state === "terminal" || run.cancelRequestedAt)
          return { id: runId };
        if (run.state === "queued") {
          const [cancelled] = await tx
            .update(runs)
            .set({
              state: "terminal",
              terminalAt: sql`statement_timestamp()`,
              cancelRequestedAt: sql`case when statement_timestamp() < ${runs.deadline} then statement_timestamp() end`,
              hookState: sql`case when statement_timestamp() < ${runs.deadline}
                and ${runs.hooks}->'onCancel' is not null then 'queued' end`,
            })
            .where(key)
            .returning({ hookState: runs.hookState });
          // A queued retry or wait may already have a live notification.
          // Withdraw it even when the cancellation queues a new hook.
          await tx
            .delete(outbox)
            .where(and(eq(outbox.ownerId, ownerId), eq(outbox.runId, runId)));
          if (cancelled?.hookState === "queued")
            await tx.insert(outbox).values({ ownerId, runId });
        } else {
          await cancelRunning(tx, target);
        }
        return { id: runId };
      }),
    catch: (cause) =>
      new PinUnavailable({
        reason: cause instanceof ProjectUnavailable ? "scope" : "storage",
      }),
  }).pipe(Effect.uninterruptible);
});
