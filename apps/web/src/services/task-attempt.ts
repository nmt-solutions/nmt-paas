import "server-only";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { database } from "@repo/database";
import { and, desc, eq, isNull, or, sql } from "@repo/database/drizzle-orm";
import {
  ResourceStarts as starts,
  TaskAttempts as attempts,
  TaskRuns as runs,
  TaskRunOutbox as outbox,
  WorkloadNodes as nodes,
} from "@repo/database/schema";
import settings from "../config/releases.json";
import { lockAccountPlan } from "./account";
import { inputExpired } from "./job-releases";
import { type planTerms, taskRetryTime } from "./platform-catalog";
import { ProjectUnavailable } from "./project-definitions";
import { checkStatus, reserve } from "./resource-starts";
import { requireIdle, SizeUnavailable } from "./service-hardware";
import { readyDependencies, releasesEnabled } from "./source-releases";
import { latestCheckpoint } from "./task-checkpoints";
import {
  readTaskRelease,
  pinTaskRelease,
  retryLimit,
  type PinnedTask,
  type RunTarget,
} from "./task-release-pins";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

export const tasksEnabled = releasesEnabled && settings.taskExecution;

export function taskKey(ownerId: string, runId: string) {
  return and(eq(runs.ownerId, ownerId), eq(runs.runId, runId));
}

// Lost assignment replies and withdrawn nodes both leave an uncertain
// guest. Revoke only the affected authority without replacing a committed
// result, ending the attempt or returning its hardware.
export const interruptTask = Effect.fn("interruptTask")(function* (
  target: ExecutionCommand | "unavailableNodes",
  scope: "unassigned" | "current" | "storage" = "current",
) {
  const pending = and(
    eq(starts.state, "recovery"),
    sql`${starts.workload} in ('task-attempt','customer-hook-attempt')`,
    sql`${starts.execution}->>'taskGrant' is not null
      and ${starts.execution}->>'taskOutcome' is null`,
  );
  // A sweep may leave locked rows for the next pass. A failed exchange
  // must instead wait for its exact command or a newer decision to win.
  const affected =
    target === "unavailableNodes"
      ? sql`(${starts.ownerId}, ${starts.requestId}) in (
          select ${starts.ownerId}, ${starts.requestId}
          from ${starts}
          where ${and(pending, checkStatus.unavailable)}
          for update skip locked
        )`
      : and(
          pending,
          eq(starts.ownerId, target.ownerId),
          eq(starts.requestId, target.requestId),
          sql`${starts.execution}->>'taskGrant' = ${buildGrant(target)}`,
          scope === "unassigned"
            ? sql`${starts.execution}->>'taskVerifier' is null`
            : undefined,
        );
  const interruption = {
    taskOutcome: "interrupted",
    state: "unknown",
    taskLog: scope === "storage" ? { skipped: "data" } : undefined,
  };
  yield* Effect.tryPromise({
    try: () =>
      database
        .update(starts)
        .set({
          execution: sql`(${starts.execution} - 'taskVerifier') || ${JSON.stringify(interruption)}::jsonb`,
        })
        .where(affected),
    catch: () => new ProjectUnavailable(),
  });
});

// Recheck the pinned build, including the publisher and cleanup receipts.
// The service's latest release can change while this run is waiting.
export async function requirePublishedBuild(
  tx: Tx,
  target: RunTarget,
  pin: PinnedTask,
) {
  const [build] = await tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, target.ownerId),
        eq(starts.requestId, pin.releaseId),
        eq(starts.projectId, target.projectId),
        eq(starts.environmentId, target.environmentId),
        eq(starts.serviceId, target.serviceId),
        eq(starts.workload, "build"),
        eq(starts.state, "released"),
      ),
    )
    .for("share");
  const release = build?.release;
  const receipt = release?.provenance?.receipt;
  const dependencies = await readyDependencies(tx, target);
  if (
    !release?.buildOnly ||
    !!release.imageCleanup ||
    release.compatibilityHold ||
    !dependencies ||
    !isDeepStrictEqual(release.apiDependencies ?? {}, dependencies) ||
    release.id !== pin.releaseId ||
    release.repoId !== pin.repoId ||
    release.installationId !== pin.installationId ||
    release.commit !== pin.commit ||
    release.sourceDigest !== pin.sourceDigest ||
    release.provenance?.outcome !== "published" ||
    release.provenance.archive !== pin.archive ||
    !receipt ||
    receipt.image !== pin.image ||
    !build?.execution?.cleanupReceipt ||
    build.execution.state !== "stopped" ||
    !isDeepStrictEqual(build.execution.publication, receipt)
  ) {
    throw new SizeUnavailable();
  }
  return receipt;
}

// The notification is a short-lived lookup key. Read the target before
// locking so submission, retirement and dispatch take locks in the same order.
export async function prepareTask(
  tx: Tx,
  notificationId: string,
  evidence: unknown,
  confirmedStop: (
    row: typeof starts.$inferSelect,
    node: typeof nodes.$inferSelect,
  ) => boolean,
) {
  await tx.execute(sql`set local lock_timeout='5s'`);
  const [target] = await tx
    .select({
      ownerId: runs.ownerId,
      runId: runs.runId,
      projectId: runs.projectId,
      environmentId: runs.environmentId,
      serviceId: runs.serviceId,
    })
    .from(outbox)
    .innerJoin(
      runs,
      and(eq(runs.ownerId, outbox.ownerId), eq(runs.runId, outbox.runId)),
    )
    .where(eq(outbox.notificationId, notificationId));
  if (!target) return;
  const { ownerId, runId, projectId, environmentId, serviceId } = target;
  const pin = await Effect.runPromise(readTaskRelease(tx, target));
  if (!pin) throw new ProjectUnavailable();
  const { plan, terms } = await lockAccountPlan(tx, ownerId);
  const [run] = await tx
    .select()
    .from(runs)
    .where(
      and(
        taskKey(ownerId, runId),
        or(eq(runs.state, "queued"), eq(runs.hookState, "queued")),
      ),
    )
    .for("update");
  if (!run) return;
  const hook = run.hookState === "queued";
  const workload = hook ? "customer-hook-attempt" : "task-attempt";
  const intent = and(
    eq(outbox.ownerId, ownerId),
    eq(outbox.runId, runId),
    eq(outbox.notificationId, notificationId),
    sql`${outbox.dueAt} > clock_timestamp()`,
  );
  const [current] = await tx.select().from(outbox).where(intent).for("update");
  if (!current) return;
  // The signed cleanup and its successor decision must still agree. A lost
  // or incomplete reservation record cannot authorize another guest.
  const [previous] = await tx
    .select({
      number: attempts.number,
      hookNumber: attempts.hookNumber,
      outcome: attempts.outcome,
      decision: attempts.decision,
      reservation: starts,
      node: nodes,
      ready: sql<boolean>`((${hook} and ${attempts.hookNumber} is null) or ${attempts.decision} = 'resume' or
          (${attempts.decision} = 'retry' and ${attempts.retryAt} <= clock_timestamp()))
        and ${starts.state} = 'released' and ${starts.workload} =
          case when ${attempts.hookNumber} is null then 'task-attempt' else 'customer-hook-attempt' end
        and ${starts.projectId} = ${projectId} and ${starts.environmentId} = ${environmentId}
        and ${starts.serviceId} = ${serviceId} and ${starts.release}->>'id' = ${pin.releaseId}
        and ${starts.execution}->>'taskOutcome' = ${attempts.outcome}`,
    })
    .from(attempts)
    .innerJoin(
      starts,
      and(
        eq(starts.ownerId, attempts.ownerId),
        eq(starts.requestId, attempts.requestId),
      ),
    )
    .leftJoin(nodes, eq(nodes.id, starts.nodeId))
    .where(and(eq(attempts.ownerId, ownerId), eq(attempts.runId, runId)))
    .orderBy(desc(attempts.number))
    .limit(1)
    .for("share", { of: starts });
  const number = (previous?.number ?? 0) + 1;
  if (
    previous &&
    (!previous.ready ||
      !previous.node ||
      !confirmedStop(previous.reservation, previous.node))
  )
    throw new SizeUnavailable();
  const hookNumber = hook ? (previous?.hookNumber ?? 0) + 1 : null;
  const hardware = hook ? pin.hookHardware : pin.task.hardware;
  if (
    !hardware ||
    !run.payload ||
    pin.held ||
    run.payloadBytes > terms.maxPayloadBytes
  )
    throw new SizeUnavailable();
  let timeoutSeconds = pin.task.timeoutSeconds;
  let deadline = run.deadline.getTime();
  if (hookNumber) {
    const key = run.cancelRequestedAt ? "onCancel" : "onFailure";
    const policy = run.hooks?.[key];
    if (
      !run.terminalAt ||
      !run.hooks ||
      !policy ||
      !isDeepStrictEqual(policy, pin.task[key]) ||
      (!run.cancelRequestedAt &&
        hookNumber === 1 &&
        previous?.outcome !== "failed") ||
      hookNumber >
        Math.min(1 + retryLimit(policy.retry ?? 0), terms.maxHookAttempts)
    )
      throw new SizeUnavailable();
    timeoutSeconds = Math.min(run.hooks.timeoutSeconds, terms.maxHookSeconds);
    // A held hook cannot extend access to the input, even when physical
    // collection is behind. Apply the earlier cutoff to the guest lease.
    deadline = Math.min(
      deadline,
      run.terminalAt.getTime() + run.retentionDays * 86_400_000,
    );
  } else {
    const checkpoint = await latestCheckpoint(tx, run);
    const waits = checkpoint?.waits ?? 0;
    if (
      previous?.decision === "resume" &&
      (!checkpoint?.due ||
        checkpoint.number !== previous.number ||
        checkpoint.executionId !==
          previous.reservation.execution?.executionId ||
        checkpoint.generation !== previous.reservation.execution.generation)
    )
      throw new SizeUnavailable();
    if (
      waits > Math.min(run.waitLimit, terms.maxWaitsPerRun) ||
      (checkpoint &&
        checkpoint.bytes >
          Math.min(pin.maxCheckpointBytes, terms.maxCheckpointBytes)) ||
      run.retryLimit !== retryLimit(pin.task.retries) ||
      number - waits >
        1 + Math.min(run.retryLimit, terms.maxAdditionalRetryAttempts) ||
      pin.task.timeoutSeconds > terms.maxTaskAttemptSeconds ||
      pin.maxResultBytes > terms.maxResultBytes
    )
      throw new SizeUnavailable();
  }

  const receipt = await requirePublishedBuild(tx, target, pin);
  if (
    receipt.bytes > terms.maxOciArchiveBytes ||
    receipt.unpacked > terms.maxUnpackedImageBytes
  ) {
    throw new SizeUnavailable();
  }
  // A consumer can lose access while queued. Revalidate the original
  // caller against current bindings without changing its saved release.
  await Effect.runPromise(
    pinTaskRelease(tx, { ...target, origin: pin.origin, taskId: pin.task.id }),
  );
  await requireIdle(tx, serviceId, workload);
  // Preserve the first request ID for existing runs. Each retry needs
  // independent command, cleanup, metering and reservation identities.
  const requestId = previous || hook ? randomUUID() : runId;
  const [request] = await tx
    .insert(starts)
    .values({
      ownerId,
      projectId,
      environmentId,
      serviceId,
      requestId,
      plan,
      workload,
      hardware,
      state: "waiting",
      reason: "host",
      deadline: run.deadline,
      release: {
        id: pin.releaseId,
        buildOnly: true,
        repoId: pin.repoId,
        commit: pin.commit,
        installationId: pin.installationId,
        sourceDigest: pin.sourceDigest,
        image: pin.image,
        archiveLimit: terms.maxOciArchiveBytes,
        unpackedLimit: terms.maxUnpackedImageBytes,
      },
    })
    .returning();
  const taskTimeoutMs = timeoutSeconds * 1000;
  if (
    !request ||
    (await reserve(tx, request, evidence, { taskTimeoutMs })).state !==
      "reserved"
  )
    throw new SizeUnavailable();
  return {
    ownerId,
    operation: {
      requestId,
      projectId,
      serviceId,
      releaseId: pin.releaseId,
      action: "start" as const,
      hook,
      task: {
        timeoutMs: taskTimeoutMs,
        deadline,
      },
    },
    async commit() {
      const [consumed] = await tx.delete(outbox).where(intent).returning();
      if (!consumed) throw new ProjectUnavailable();
      const [saved] = await tx
        .update(runs)
        .set(hook ? { hookState: "running" } : { state: "running" })
        .where(
          and(
            taskKey(ownerId, runId),
            hook ? eq(runs.hookState, "queued") : eq(runs.state, "queued"),
            sql`${runs.deadline} > clock_timestamp()`,
            sql`not (${inputExpired})`,
          ),
        )
        .returning({ id: runs.runId });
      if (!saved) throw new ProjectUnavailable();
      await tx
        .insert(attempts)
        .values({ ownerId, runId, requestId, number, hookNumber });
    },
  };
}

// The node only knows a reservation. Resolve its live run on the server,
// so a previous generation cannot exchange credentials for a new attempt.
export async function activeTaskAttempt(
  tx: Tx,
  ownerId: string,
  requestId: string,
) {
  const [attempt] = await tx
    .select({
      runId: attempts.runId,
      number: attempts.number,
      hookNumber: attempts.hookNumber,
    })
    .from(attempts)
    .where(
      and(
        eq(attempts.ownerId, ownerId),
        eq(attempts.requestId, requestId),
        isNull(attempts.finishedAt),
      ),
    );
  return attempt;
}

// Revalidate the original caller before heartbeat or renewal. If the
// coordinator crashed before issuing a credential there is nothing to resume.
export async function canContinueTask(
  tx: Tx,
  request: typeof starts.$inferSelect,
) {
  if (
    !tasksEnabled ||
    !request.execution?.taskVerifier ||
    request.execution.taskGraceUntil ||
    request.execution.taskOutcome
  )
    return false;
  const { ownerId, projectId, environmentId, serviceId, requestId } = request;
  const attempt = await activeTaskAttempt(tx, ownerId, requestId);
  if (!attempt) return false;
  const target = {
    ownerId,
    projectId,
    environmentId,
    serviceId,
    runId: attempt.runId,
  };
  const pin = await Effect.runPromise(
    readTaskRelease(tx, target).pipe(Effect.orElseSucceed(() => null)),
  );
  if (
    !pin ||
    pin.releaseId !== request.release?.id ||
    pin.image !== request.release.image
  )
    return false;
  const current = pinTaskRelease(tx, {
    ...target,
    taskId: pin.task.id,
    origin: pin.origin,
  });
  return Effect.runPromise(Effect.isSuccess(current));
}

type Attempt = typeof attempts.$inferSelect;

function decideNextAttempt(
  run: Pick<
    typeof runs.$inferSelect,
    "deadline" | "retryLimit" | "cancelRequestedAt"
  >,
  number: number,
  outcome: NonNullable<Attempt["outcome"]>,
  finishedAt: number,
  planLimit: number,
  retiring: boolean,
): Pick<Attempt, "decision" | "retryAt"> {
  if (outcome === "succeeded") return { decision: "succeeded", retryAt: null };
  if (run.cancelRequestedAt) return { decision: "cancelled", retryAt: null };
  if (finishedAt >= run.deadline.getTime())
    return { decision: "deadline", retryAt: null };
  if (retiring) return { decision: "retired", retryAt: null };
  if (outcome === "checkpointed") return { decision: "resume", retryAt: null };
  if (!run.retryLimit) return { decision: "off", retryAt: null };
  if (number > Math.min(run.retryLimit, planLimit))
    return { decision: "exhausted", retryAt: null };

  // Sample once per committed failure. Redis delay and redelivery never
  // move this instant, even after the original intent has been lost.
  const due = taskRetryTime(finishedAt, number, run.deadline.getTime());
  if (due === null) return { decision: "deadline", retryAt: null };
  return { decision: "retry", retryAt: new Date(due) };
}

// The execution lock and signed stop are still held. Commit the decision
// with usage and cleanup, without depending on access to a retiring service.
export async function finishTask(
  tx: Tx,
  request: typeof starts.$inferSelect,
  terms: ReturnType<typeof planTerms>,
  retiring: boolean,
) {
  const { ownerId, requestId, execution } = request;
  const attempt = await activeTaskAttempt(tx, ownerId, requestId);
  if (
    !attempt ||
    !execution?.cleanupReceipt ||
    !execution.confirmedAt ||
    !execution.taskOutcome
  )
    throw new ProjectUnavailable();
  const { runId, number, hookNumber } = attempt;
  if (Boolean(hookNumber) !== (request.workload === "customer-hook-attempt"))
    throw new ProjectUnavailable();
  const key = and(
    taskKey(ownerId, runId),
    hookNumber ? eq(runs.hookState, "running") : eq(runs.state, "running"),
    eq(runs.projectId, request.projectId),
    eq(runs.environmentId, request.environmentId),
    eq(runs.serviceId, request.serviceId),
  );
  const [run] = await tx
    .select({
      deadline: runs.deadline,
      retryLimit: runs.retryLimit,
      hooks: runs.hooks,
      cancelRequestedAt: runs.cancelRequestedAt,
    })
    .from(runs)
    .where(key)
    .for("update");
  if (!run) throw new ProjectUnavailable();
  const { taskOutcome: outcome, confirmedAt } = execution;
  const checkpoint = hookNumber
    ? undefined
    : await latestCheckpoint(tx, { ownerId, runId });
  if (
    outcome === "checkpointed" &&
    (checkpoint?.number !== number ||
      checkpoint.executionId !== execution.executionId ||
      checkpoint.generation !== execution.generation)
  )
    throw new ProjectUnavailable();
  // Every restart has a fresh attempt identity, but voluntary waits never
  // advance the retry count or its exponential delay.
  const hook = run.cancelRequestedAt
    ? run.hooks?.onCancel
    : run.hooks?.onFailure;
  // A cancellation selects the hook. It must not cancel the hook itself.
  const decision = decideNextAttempt(
    hookNumber
      ? {
          deadline: run.deadline,
          retryLimit:
            hook?.retry?.safe === true ? hook.retry.maxAdditionalAttempts : 0,
          cancelRequestedAt: null,
        }
      : run,
    hookNumber ?? number - (checkpoint?.waits ?? 0),
    outcome,
    confirmedAt,
    hookNumber ? terms.maxHookAttempts - 1 : terms.maxAdditionalRetryAttempts,
    retiring,
  );
  const [closed] = await tx
    .update(attempts)
    .set({ finishedAt: new Date(confirmedAt), outcome, ...decision })
    .where(
      and(
        eq(attempts.ownerId, ownerId),
        eq(attempts.requestId, requestId),
        isNull(attempts.finishedAt),
      ),
    )
    .returning({ id: attempts.requestId });
  if (!closed) throw new ProjectUnavailable();
  const dueAt =
    decision.decision === "resume" ? checkpoint?.resumeAt : decision.retryAt;
  if (dueAt) {
    await tx
      .update(runs)
      .set(hookNumber ? { hookState: "queued" } : { state: "queued" })
      .where(key);
  } else if (hookNumber) {
    if (outcome === "checkpointed") throw new ProjectUnavailable();
    await tx.update(runs).set({ hookState: outcome }).where(key);
    return;
  } else {
    const queueHook =
      !retiring && hook && (run.cancelRequestedAt || outcome === "failed");
    await tx
      .update(runs)
      .set({
        state: "terminal",
        terminalAt: sql`clock_timestamp()`,
        hookState: queueHook ? "queued" : null,
      })
      .where(key);
    if (!queueHook) return;
  }
  // A restored or concurrently reconstructed intent may still name the
  // last attempt. Fence it in the same commit as the signed stop.
  await tx
    .insert(outbox)
    .values({ ownerId, runId, dueAt: dueAt ?? sql`clock_timestamp()` })
    .onConflictDoUpdate({
      target: [outbox.ownerId, outbox.runId],
      set: { notificationId: null, dueAt: sql`excluded."dueAt"` },
    });
}
