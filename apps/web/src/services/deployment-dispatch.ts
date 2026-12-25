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
import { withAppLifecycle } from "@repo/database/access-layer/lifecycle";
import type * as Fiber from "effect/Fiber";
import { collectExpiredDeploymentLogs } from "@repo/database/access-layer/deployment-logs.dal";
import type { GithubError } from "./github";
import { DeploymentHost } from "./cp-api-client";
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

export class SubmissionError extends Data.TaggedError("SubmissionError")<{
  readonly code:
    | "BAD_REQUEST"
    | "BAD_GATEWAY"
    | "NOT_FOUND"
    | "CONFLICT"
    | "TOO_MANY_REQUESTS"
    | "INTERNAL_SERVER_ERROR";
  readonly message: string;
}> {}

// Only the tRPC entry points and the Promise adapters translate public failures.
export function deploymentError(error: SubmissionError | GithubError) {
  return new TRPCError({ code: error.code, message: error.message });
}

export function loadSubmission(userId: string, submissionId: string) {
  return Effect.tryPromise({
    try: () => getDeploymentSubmission(userId, submissionId),
    catch: () =>
      new SubmissionError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to load the saved deployment. Try again.",
      }),
  });
}

export const matchSubmission = Effect.fn("matchSubmission")(function* (
  submission: Submission,
) {
  const existing = yield* loadSubmission(
    submission.userId,
    submission.submissionId,
  );
  if (existing && existing.dispatch.requestHash !== submission.requestHash) {
    return yield* admissionError(new SubmissionConflict());
  }
  return existing;
});

export function existingSubmission(submission: Submission) {
  return Effect.runPromise(
    matchSubmission(submission).pipe(Effect.mapError(deploymentError)),
  );
}

export function admissionError(
  error: unknown,
  message = "Unable to save deployment. Retry using the same submission identity.",
) {
  if (error instanceof AdmissionDenied) {
    return new SubmissionError({ code: "NOT_FOUND", message: error.message });
  }
  return error instanceof SubmissionConflict
    ? new SubmissionError({ code: "CONFLICT", message: error.message })
    : new SubmissionError({ code: "INTERNAL_SERVER_ERROR", message });
}

const requireSubmission = Effect.fnUntraced(function* (submission: Submission) {
  const accepted = yield* matchSubmission(submission);
  if (!accepted) {
    return yield* new SubmissionError({
      code: "NOT_FOUND",
      message: "Submission not found",
    });
  }
  return accepted;
});

export const handOffSubmission = Effect.fn("handOffSubmission")(function* (
  submission: Submission,
) {
  const accepted = yield* requireSubmission(submission);
  // An interrupted handoff leaves its committed lease for normal recovery.
  yield* recoverPendingDispatches(accepted.deployment.id).pipe(Effect.ignore);
  return submissionResult(yield* requireSubmission(submission));
});

// Promise form for callers outside an Effect request.
export function dispatchSubmission(submission: Submission) {
  return Effect.runPromise(
    handOffSubmission(submission).pipe(
      Effect.provide(DeploymentHost.layer),
      Effect.mapError(deploymentError),
    ),
  );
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

  const host = yield* DeploymentHost;
  const response = yield* host
    .deploy(dispatch.deploymentId, dispatch.userId)
    .pipe(Effect.catchTag("HandoffUnavailable", () => Effect.succeed(null)));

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
  }).pipe(Effect.uninterruptible);
});

const warnDispatch = () =>
  Effect.sync(() => {
    console.warn(
      "Deployment dispatch recovery is unavailable. Saved intents will be retried.",
    );
  });

const recoverDispatch = Effect.fn("recoverDispatch")(function* (
  dispatch: Dispatch,
) {
  const accepted = yield* loadSubmission(
    dispatch.userId,
    dispatch.submissionId,
  );
  if (!accepted) return;
  const appId = accepted.app.id;
  yield* withAppLifecycle(appId, deliver(dispatch, appId));
}, Effect.catch(warnDispatch));

const recoverPendingDispatches = Effect.fn("recoverPendingDispatches")(
  function* (deploymentId?: number) {
    const claimed = yield* Effect.tryPromise({
      try: () => claimPendingDispatches(deploymentId),
      catch: () => new DispatchUnavailable(),
    }).pipe(Effect.uninterruptible);

    // Each lease is independent. All in-flight deliveries belong to this pass.
    yield* Effect.forEach(claimed, recoverDispatch, {
      concurrency: 10,
      discard: true,
    });
  },
);

const recovery = Effect.gen(function* () {
  while (true) {
    yield* Effect.tryPromise(() => collectExpiredDeploymentLogs()).pipe(
      Effect.uninterruptible,
      Effect.catch(() =>
        Effect.sync(() =>
          console.warn("Deployment log cleanup unavailable. Retrying."),
        ),
      ),
    );
    yield* recoverPendingDispatches().pipe(Effect.catch(warnDispatch));
    yield* Effect.sleep("5 seconds");
  }
});

const shutdown = Effect.callback<void>((resume) => {
  function remove() {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
  function stop() {
    remove();
    resume(Effect.void);
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return Effect.sync(remove);
});

const recoveryGlobal = globalThis as typeof globalThis & {
  deploymentDispatchRecovery?: Fiber.Fiber<void>;
};

export function startDeploymentDispatchRecovery() {
  if (recoveryGlobal.deploymentDispatchRecovery) return;
  // One process-owned root across Next reloads. Shutdown interrupts the pass
  // and joins its child fibers and lock finalizers before retiring the root.
  const worker = Effect.runFork(
    Effect.raceFirst(shutdown, recovery).pipe(
      Effect.provide(DeploymentHost.layer),
    ),
  );
  recoveryGlobal.deploymentDispatchRecovery = worker;
  worker.addObserver(() => {
    delete recoveryGlobal.deploymentDispatchRecovery;
  });
}
