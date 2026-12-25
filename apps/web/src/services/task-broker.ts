import "server-only";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import { serialize } from "@nmt/jobs";
import {
  buildGrant,
  isTaskWorkload,
  taskExchange,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ResourceStarts as starts,
  WorkloadNodes as nodes,
  TaskRuns as runs,
  TaskResults,
  Artifacts,
} from "@repo/database/schema";
import { ArtifactStore, artifactsEnabled } from "./artifact-store";
import { digest } from "./artifact-objects";
import { uploadExpiry } from "./artifacts";
import { lockAccountPlan } from "./account";
import { verifyBudget } from "./bounded-executions";
import { matchesAssignment } from "./execution-identity";
import { catalog } from "./platform-catalog";
import { coversIssuedPlan } from "./plan-terms";
import { ProjectUnavailable } from "./project-definitions";
import { RuntimeEvidence } from "./service-hardware";
import {
  activeTaskAttempt,
  interruptTask,
  taskKey,
  tasksEnabled,
  requirePublishedBuild,
} from "./task-attempt";
import { readTaskRelease, pinTaskRelease } from "./task-release-pins";
import { guestProgress, saveCheckpoint } from "./task-checkpoints";
import {
  checkTaskStorage,
  fitsTaskStorage,
  SubmissionRejected,
} from "./task-submission";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
export type TaskGuest = {
  command: ExecutionCommand;
  bootId: string;
  credentialId: string;
};

function verifier(token: string) {
  return createHash("sha256").update(token).digest();
}

// Only the reviewed private machine broker can supply a signed VM identity.
// Neither the console nor the submission API accepts a guest credential.
export async function authorizeTaskGuest(
  tx: Tx,
  guest: TaskGuest,
  evidence: unknown,
) {
  const { command, bootId, credentialId } = guest;
  const { ownerId, projectId, environmentId, serviceId, requestId } = command;
  if (!tasksEnabled || !isTaskWorkload(command.workload) || !command.release)
    throw new ProjectUnavailable();
  const attempt = await activeTaskAttempt(tx, ownerId, requestId);
  const hook = command.workload === "customer-hook-attempt";
  if (!attempt || Boolean(attempt.hookNumber) !== hook)
    throw new ProjectUnavailable();
  const { runId } = attempt;
  const target = { ownerId, projectId, environmentId, serviceId, runId };
  const pin = await Effect.runPromise(readTaskRelease(tx, target));
  const { plan, terms } = await lockAccountPlan(tx, ownerId);
  const [run] = await tx
    .select()
    .from(runs)
    .where(
      and(
        taskKey(ownerId, runId),
        eq(runs.serviceId, serviceId),
        eq(runs.projectId, projectId),
        eq(runs.environmentId, environmentId),
        hook
          ? eq(runs.hookState, "running")
          : and(eq(runs.state, "running"), isNull(runs.cancelRequestedAt)),
      ),
    )
    .for("update");
  const key = and(
    eq(starts.ownerId, ownerId),
    eq(starts.requestId, requestId),
    eq(starts.nodeId, command.nodeId),
    eq(starts.serviceId, serviceId),
    eq(starts.environmentId, environmentId),
    eq(starts.projectId, projectId),
    eq(starts.state, "recovery"),
    eq(starts.workload, command.workload),
  );
  const [request] = await tx.select().from(starts).where(key).for("update");
  const execution = request?.execution;
  if (
    !pin ||
    !run?.payload ||
    !request ||
    !coversIssuedPlan(plan, request.plan) ||
    pin.releaseId !== command.release.id ||
    pin.image !== command.release.image ||
    !isDeepStrictEqual(
      request.hardware,
      hook ? pin.hookHardware : pin.task.hardware,
    ) ||
    !execution?.heartbeatAt ||
    execution.pending ||
    execution.stopRequested ||
    execution.state !== "running" ||
    execution.issuedNodeId !== command.nodeId ||
    !matchesAssignment(request, execution) ||
    execution.taskOutcome ||
    execution.executionId !== command.executionId ||
    execution.generation !== command.generation ||
    execution.volumeId !== command.volumeId ||
    execution.issuedAt !== command.issuedAt ||
    execution.expiresAt !== command.expiresAt ||
    execution.sequence !== command.sequence ||
    execution.operationId !== command.operationId ||
    execution.leaseExpiresAt !== command.leaseExpiresAt ||
    execution.leaseIssuedAt !== command.leaseIssuedAt ||
    execution.bootId !== bootId ||
    execution.credentialId !== credentialId ||
    execution.taskGrant !== buildGrant(command)
  )
    throw new ProjectUnavailable();
  await Effect.runPromise(
    pinTaskRelease(tx, { ...target, taskId: pin.task.id, origin: pin.origin }),
  );
  const end = Math.min(
    run.deadline.getTime(),
    execution.expiresAt,
    execution.leaseExpiresAt,
  );
  const freshUntil = Math.min(
    end,
    execution.heartbeatAt +
      catalog.executionDefaults.leaseRenewalSeconds * 1000,
  );
  const budget = await verifyBudget(tx, request, evidence);
  const guard = and(
    key,
    budget,
    sql`clock_timestamp() < to_timestamp(${freshUntil}::double precision /1000)`,
  );
  return {
    guard,
    execution,
    pin,
    run,
    attempt,
    logRate: command.logRate,
    logBytes: command.logBytes,
    maxCheckpointBytes: Math.min(
      pin.maxCheckpointBytes,
      terms.maxCheckpointBytes,
    ),
    maxResultBytes: Math.min(pin.maxResultBytes, terms.maxResultBytes),
    maxArtifactAndTaskObjectBytes: terms.maxArtifactAndTaskObjectBytes,
  };
}

export const openTaskGuest = Effect.fn("openTaskGuest")(function* (
  guest: TaskGuest,
) {
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const {
          execution,
          guard,
          run,
          pin,
          logRate,
          logBytes,
          maxResultBytes,
          maxCheckpointBytes,
        } = await authorizeTaskGuest(tx, guest, evidence);
        if (
          guest.command.action !== "start" ||
          execution.taskVerifier ||
          pin.held
        )
          throw new ProjectUnavailable();
        await requirePublishedBuild(tx, run, pin);
        const context =
          run.hookState === "running"
            ? {
                hook: run.cancelRequestedAt ? "onCancel" : "onFailure",
                runId: run.runId,
              }
            : {
                maxCheckpointBytes,
                checkpoint: await guestProgress(tx, run, maxCheckpointBytes),
              };
        const token = randomBytes(32).toString("hex");
        const [saved] = await tx
          .update(starts)
          .set({
            execution: {
              ...execution,
              taskVerifier: verifier(token).toString("hex"),
            },
          })
          .where(guard)
          .returning({ id: starts.requestId });
        if (!saved) throw new ProjectUnavailable();
        const { id, module, exportName } = pin.task;
        return {
          token,
          id,
          module,
          exportName,
          logRate,
          logBytes,
          maxResultBytes,
          ...context,
          payload: JSON.parse(run.payload!) as unknown,
        };
      }),
    catch: () => new ProjectUnavailable(),
  });
});

async function authorizeOutput(
  tx: Tx,
  guest: TaskGuest,
  evidence: unknown,
  output: string,
) {
  const authority = await authorizeTaskGuest(tx, guest, evidence);
  const { execution } = authority;
  const token = output.slice(0, 64);
  if (
    !execution.taskVerifier ||
    output[64] !== "\n" ||
    !timingSafeEqual(
      verifier(token),
      Buffer.from(execution.taskVerifier, "hex"),
    )
  )
    throw new ProjectUnavailable();

  return authority;
}

// Only expose a local quota decision. Object store and guest diagnostics
// must never reach the run history.
function resultFailure(error: unknown) {
  if (error instanceof SubmissionRejected && error.reason === "objects")
    return error;
  return new ProjectUnavailable();
}

// Keep the upload outside the execution transaction. The second authorization
// fences cancellation, new leases, stale deliveries and billing changes.
const stageResult = Effect.fn("stageResult")(function* (
  guest: TaskGuest,
  output: string,
  result: string,
  evidence: unknown,
) {
  const store = yield* ArtifactStore;
  const data = Buffer.from(result);
  const manifest = yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const {
          execution,
          guard,
          run,
          attempt,
          maxResultBytes,
          maxArtifactAndTaskObjectBytes,
        } = await authorizeOutput(tx, guest, evidence, output);
        if (
          attempt.hookNumber ||
          data.length > maxResultBytes ||
          serialize(JSON.parse(result), maxResultBytes) !== result
        )
          throw new ProjectUnavailable();
        await checkTaskStorage(
          tx,
          run.ownerId,
          data.length,
          maxArtifactAndTaskObjectBytes,
        );
        const [active] = await tx
          .select({ id: starts.requestId })
          .from(starts)
          .where(guard);
        if (!active) throw new ProjectUnavailable();
        const [file] = await tx
          .insert(Artifacts)
          .values({
            ownerId: run.ownerId,
            projectId: run.projectId,
            environmentId: run.environmentId,
            serviceId: run.serviceId,
            runId: run.runId,
            requestId: execution.executionId,
            executionId: execution.executionId,
            generation: execution.generation,
            bytes: data.length,
            sha256: digest(data),
            state: "uploading",
            name: "result.json",
            expiresAt: uploadExpiry,
          })
          .returning();
        if (!file) throw new ProjectUnavailable();
        return file;
      }),
    catch: resultFailure,
  }).pipe(Effect.uninterruptible);
  yield* joinedRequest({
    try: (signal) => store.publish(manifest, data, signal),
    catch: resultFailure,
  });
  return manifest;
});

// The guest is untrusted. Permit one small numeric summary, never a guest
// message, timestamp or caller-selected resource. Older guests omit it.
const summary = /^log:([1-9][0-9]{0,8}):([01]):/;

// A wait prefix cannot collide with a JSON result. An empty body denotes
// handler failure. Never retain guest diagnostics.
export const submitTaskResult = Effect.fn("submitTaskResult")(function* (
  guest: TaskGuest,
  output: string,
) {
  const evidence = yield* RuntimeEvidence;
  const body = output.slice(65);
  const header = summary.exec(body);
  if (body.startsWith("log:") && !header)
    return yield* new ProjectUnavailable();
  const result = header ? body.slice(header[0].length) : body;
  const manifest =
    artifactsEnabled &&
    guest.command.workload === "task-attempt" &&
    result &&
    !result.startsWith("wait:")
      ? yield* stageResult(guest, output, result, evidence).pipe(
          Effect.provide(ArtifactStore.layer),
          Effect.mapError(resultFailure),
        )
      : undefined;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const {
          execution,
          guard,
          run,
          attempt,
          maxResultBytes,
          maxCheckpointBytes,
          maxArtifactAndTaskObjectBytes,
          logBytes,
        } = await authorizeOutput(tx, guest, evidence, output);
        const waiting = result.startsWith("wait:");
        if (attempt.hookNumber) {
          // Hooks may acknowledge completion or fail, never publish a task
          // result or extend their attempt budget through a durable wait.
          if (result && result !== "null") throw new ProjectUnavailable();
        } else if (waiting) {
          await saveCheckpoint(
            tx,
            run,
            attempt,
            execution,
            result,
            maxCheckpointBytes,
          );
        } else if (result) {
          const bytes = Buffer.byteLength(result);
          if (
            bytes > maxResultBytes ||
            serialize(JSON.parse(result), maxResultBytes) !== result
          )
            throw new ProjectUnavailable();
          await checkTaskStorage(
            tx,
            run.ownerId,
            manifest ? 0 : bytes,
            maxArtifactAndTaskObjectBytes,
          );
          if (manifest) {
            const [saved] = await tx
              .update(Artifacts)
              .set({ state: "ready" })
              .where(
                and(
                  eq(Artifacts.id, manifest.id),
                  eq(Artifacts.state, "uploading"),
                  eq(Artifacts.ownerId, run.ownerId),
                  eq(Artifacts.runId, run.runId),
                  eq(Artifacts.executionId, execution.executionId),
                  eq(Artifacts.generation, execution.generation),
                  sql`${Artifacts.expiresAt}>clock_timestamp()`,
                ),
              )
              .returning({ id: Artifacts.id });
            if (!saved) throw new ProjectUnavailable();
          }
          await tx.insert(TaskResults).values({
            ownerId: run.ownerId,
            runId: run.runId,
            executionId: execution.executionId,
            generation: execution.generation,
            result: manifest ? null : result,
            artifactId: manifest?.id,
          });
        }
        // The account is still locked. Progress and results take priority
        // over an optional log. A skipped log needs only a status bit.
        let taskLog: typeof execution.taskLog;
        if (header) {
          const [, count, truncated] = header;
          const bytes = Math.min(Number(count), logBytes);
          const message =
            truncated === "1" || bytes < Number(count)
              ? `Output truncated at ${bytes} bytes`
              : `Output hidden · ${bytes} bytes`;
          const fits = await fitsTaskStorage(
            tx,
            run.ownerId,
            Buffer.byteLength(message),
            maxArtifactAndTaskObjectBytes,
          );
          taskLog = fits ? message : { skipped: "log" };
        }
        const [saved] = await tx
          .update(starts)
          .set({
            execution: {
              ...execution,
              taskLog,
              taskOutcome: waiting
                ? "checkpointed"
                : result
                  ? "succeeded"
                  : "failed",
              taskVerifier: undefined,
            },
          })
          .where(guard)
          .returning({ id: starts.requestId });
        if (!saved) throw new ProjectUnavailable();
      }),
    catch: resultFailure,
  }).pipe(Effect.uninterruptible);
});

export const exchangeGuest = Effect.fn("exchangeGuest")(function* (
  guest: TaskGuest,
) {
  // Install the interrupt handler before restoring cancellation. A committed
  // one-use credential must never be abandoned between claim and exchange.
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { command } = guest;
      // Another replica may already have issued the only credential for
      // this command. Losing that race must not revoke the winner.
      const assignment =
        command.action === "start"
          ? yield* openTaskGuest(guest).pipe(
              Effect.catch(() => interruptTask(command, "unassigned")),
            )
          : undefined;
      if (command.action === "start" && !assignment) return;
      const exchange = Effect.gen(function* () {
        const [node] = yield* Effect.tryPromise(() =>
          database
            .select({ publicKey: nodes.publicKey })
            .from(nodes)
            .innerJoin(starts, eq(starts.nodeId, nodes.id))
            .where(
              and(
                eq(nodes.id, command.nodeId),
                eq(nodes.hostId, command.hostId),
                eq(nodes.ownerId, command.operatorId),
                eq(nodes.bundleDigest, command.bundleDigest),
                isNull(nodes.revokedAt),
                isNull(nodes.drainingAt),
                // Another replica may have stopped this attempt since we
                // prepared the assignment. Never send it to a later lease.
                eq(starts.ownerId, command.ownerId),
                eq(starts.requestId, command.requestId),
                eq(starts.state, "recovery"),
                sql`${nodes.enrolledAt} is not null and ${nodes.revision} >= ${starts.nodeRevision}
              and ${starts.execution}->>'issuedNodeId' = ${nodes.id}::text
              and ${starts.execution}->>'taskGrant' = ${buildGrant(command)}
              and ${starts.execution}->>'bootId' = ${guest.bootId}
              and ${starts.execution}->>'credentialId' = ${guest.credentialId}
              and ${starts.execution}->>'taskVerifier' is not null
              and ${starts.execution}->>'taskOutcome' is null`,
              ),
            ),
        );
        if (!node) return yield* new ProjectUnavailable();
        const output = yield* taskExchange(
          { ...guest, publicKey: node.publicKey },
          assignment,
        );
        if (output !== undefined) yield* submitTaskResult(guest, output);
      });
      // A missing assignment reply can mean the handler already ran. Withdraw
      // this generation and let reconciliation stop it without sending it again.
      yield* restore(exchange).pipe(
        Effect.onInterrupt(() =>
          interruptTask(command, "current").pipe(Effect.ignore),
        ),
        Effect.catch((error) =>
          interruptTask(
            command,
            error instanceof SubmissionRejected ? "storage" : "current",
          ),
        ),
      );
    }),
  );
});
