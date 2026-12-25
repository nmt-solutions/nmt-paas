import "server-only";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { createHmac, randomUUID } from "node:crypto";
import {
  AdmissionDenied,
  claimPendingDispatches,
  finishDispatch,
  getDeploymentSubmission,
  SubmissionConflict,
  type Submission,
} from "@repo/database/access-layer/deployment-dispatch.dal";
import { TRPCError } from "@trpc/server";
import { withAppLifecycleLock } from "@repo/database/access-layer/app-retirement.dal";
import { collectExpiredDeploymentLogs } from "@repo/database/access-layer/deployment-logs.dal";
import cpApiClient from "./cp-api-client";
import env from "@/env/vars";

export function deploymentSubmission(
  userId: string,
  submissionId: string | undefined,
  request: unknown,
): Submission {
  return {
    userId,
    submissionId: submissionId ?? randomUUID(),
    requestHash: createHmac("sha256", env.variables.ENV_ENCRYPTION_KEY)
      .update(JSON.stringify(request))
      .digest("hex"),
  };
}

export async function existingSubmission(submission: Submission) {
  const existing = await getDeploymentSubmission(
    submission.userId,
    submission.submissionId,
  );
  if (existing && existing.dispatch.requestHash !== submission.requestHash)
    throw admissionError(new SubmissionConflict());
  return existing;
}

export function admissionError(
  error: unknown,
  message = "Unable to save deployment. Retry using the same submission identity.",
) {
  if (error instanceof AdmissionDenied)
    return new TRPCError({ code: "NOT_FOUND", message: error.message });
  return error instanceof SubmissionConflict
    ? new TRPCError({ code: "CONFLICT", message: error.message })
    : new TRPCError({ code: "INTERNAL_SERVER_ERROR", message });
}

export async function dispatchSubmission(submission: Submission) {
  const accepted = await getDeploymentSubmission(
    submission.userId,
    submission.submissionId,
  );
  if (!accepted)
    throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found" });
  await recoverPendingDispatches(accepted.deployment.id).catch(() => undefined);
  // Confirmation persistence can fail after enqueue. Read only durable state;
  // the lease will expire and the existing producer identity deduplicates retry.
  const current = await getDeploymentSubmission(
    submission.userId,
    submission.submissionId,
  );
  if (!current)
    throw new TRPCError({ code: "NOT_FOUND", message: "Submission not found" });
  return submissionResult(current);
}

const outcomes = {
  dispatched: {
    outcome: "accepted",
    message: "Check the deployment logs for progress.",
  },
  pending: {
    outcome: "uncertain",
    message: "Waiting for confirmation. We’ll retry automatically.",
  },
  rejected: {
    outcome: "rejected",
    message: "Contact support before retrying.",
  },
  superseded: {
    outcome: "superseded",
    message: "Select View latest to see its progress.",
  },
} as const;

export function submissionResult(
  accepted: NonNullable<Awaited<ReturnType<typeof getDeploymentSubmission>>>,
) {
  const state = accepted.dispatch.state;
  const { generation, status } = accepted.deployment;
  const { desiredGeneration } = accepted.app;
  const superseded = generation !== desiredGeneration;
  return {
    ...outcomes[superseded ? "superseded" : state],
    generation,
    desiredGeneration,
    observedState: status === "queued" ? ("pending" as const) : status,
    executionComplete: accepted.deployment.executionComplete,
    submissionId: accepted.dispatch.submissionId,
    deploymentId: accepted.deployment.id,
    appId: accepted.app.id,
    projectId: accepted.project.id,
    branch: accepted.deployment.branch,
    dispatchState: state,
    attempts: accepted.dispatch.attempts,
    nextAttemptAt:
      !superseded && state === "pending"
        ? (accepted.dispatch.leaseUntil ?? accepted.dispatch.nextAttemptAt)
        : null,
  };
}

class DispatchUnavailable extends Data.TaggedError("DispatchUnavailable") {}

type Dispatch = Awaited<ReturnType<typeof claimPendingDispatches>>[number];

const deliver = Effect.fn("deliverDeployment")(function* (
  dispatch: Dispatch,
  appId: number,
) {
  // A lease can expire or a newer admission can win while we wait for the
  // lifecycle lock. Read the entire owner and generation scope together.
  const current = yield* Effect.tryPromise({
    try: () => getDeploymentSubmission(dispatch.userId, dispatch.submissionId),
    catch: () => new DispatchUnavailable(),
  });
  if (
    !current ||
    current.app.id !== appId ||
    current.dispatch.deploymentId !== dispatch.deploymentId ||
    current.dispatch.lease !== dispatch.lease ||
    current.dispatch.state !== "pending" ||
    current.deployment.generation !== current.app.desiredGeneration
  ) {
    return;
  }

  const response = yield* Effect.tryPromise({
    try: () =>
      cpApiClient.queueDeployment(dispatch.deploymentId, dispatch.userId),
    catch: () => new DispatchUnavailable(),
  }).pipe(Effect.catchTag("DispatchUnavailable", () => Effect.succeed(null)));

  let state: Dispatch["state"] = "pending";
  if (response?.status === "success" && response.data === true) {
    state = "dispatched";
  } else if (
    response?.status === "error" &&
    [400, 409, 422].includes(response.statusCode)
  ) {
    state = "rejected";
  }
  // A lost reply is inconclusive. Never copy an HTTP body into the ledger.
  yield* Effect.tryPromise({
    try: () => finishDispatch(dispatch, state),
    catch: () => new DispatchUnavailable(),
  });
});

async function recoverPendingDispatches(deploymentId?: number) {
  const claimed = await claimPendingDispatches(deploymentId);
  await Promise.all(
    claimed.map(async (dispatch) => {
      const accepted = await getDeploymentSubmission(
        dispatch.userId,
        dispatch.submissionId,
      );
      if (!accepted) return;
      // The lease is already committed. Share retirement's session lock, then
      // reload eligibility after waiting; no DB transaction spans host HTTP.
      await withAppLifecycleLock(accepted.app.id, () =>
        Effect.runPromise(deliver(dispatch, accepted.app.id)),
      );
    }),
  );
}

const recoveryGlobal = globalThis as typeof globalThis & {
  deploymentDispatchRecoveryStarted?: boolean;
};
export function startDeploymentDispatchRecovery() {
  if (recoveryGlobal.deploymentDispatchRecoveryStarted) return;
  recoveryGlobal.deploymentDispatchRecoveryStarted = true;
  const tick = async () => {
    await collectExpiredDeploymentLogs().catch(() => {
      console.warn("Deployment log cleanup unavailable. Retrying.");
    });
    try {
      await recoverPendingDispatches();
    } catch {
      console.warn(
        "Deployment dispatch recovery is unavailable; saved intents will be retried.",
      );
    } finally {
      setTimeout(() => {
        void tick();
      }, 5_000).unref();
    }
  };
  void tick();
}
