import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { safeDiagnosticError } from "../services/diagnostics.js";
import type { DeploymentExecutionDependencies } from "./execute-deployment.js";

export class DeploymentFailure extends Data.TaggedError("DeploymentFailure")<{
  message: string;
}> {}

export function failure(error: unknown) {
  return new DeploymentFailure({ message: safeDiagnosticError(error).message });
}

// A signal can stop streaming I/O. For non-cancellable driver calls, join the
// response and any compensation before returning the app lock to the next job.
export function step<A>(operation: (signal: AbortSignal) => Promise<A>) {
  return Effect.callback<A, DeploymentFailure>((resume, signal) => {
    async function run() {
      try {
        const value = await operation(signal);
        resume(Effect.succeed(value));
      } catch (error) {
        resume(Effect.fail(failure(error)));
      }
    }
    const pending = run();
    return Effect.promise(() => pending);
  });
}

export function appCoordinator({
  withAppLifecycle,
  withAppLifecycleLock,
}: Pick<
  DeploymentExecutionDependencies,
  "withAppLifecycle" | "withAppLifecycleLock"
>) {
  const locks = new Map<number, { gate: Semaphore.Semaphore; users: number }>();

  function exclusive<A>(
    appId: number,
    work: Effect.Effect<A, DeploymentFailure>,
  ) {
    if (withAppLifecycle) {
      return withAppLifecycle(appId, work).pipe(
        Effect.mapError((error) =>
          error instanceof DeploymentFailure
            ? error
            : new DeploymentFailure({
                message: "Deployment coordination unavailable",
              }),
        ),
      );
    }
    if (withAppLifecycleLock) {
      return step((signal) =>
        withAppLifecycleLock(appId, () => Effect.runPromise(work, { signal })),
      );
    }
    return work;
  }

  return <A>(appId: number, work: Effect.Effect<A, DeploymentFailure>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const lock = locks.get(appId) ?? {
          gate: Semaphore.makeUnsafe(1),
          users: 0,
        };
        lock.users++;
        locks.set(appId, lock);
        return lock;
      }),
      ({ gate }) => gate.withPermit(exclusive(appId, work)),
      (lock) =>
        Effect.sync(() => {
          lock.users--;
          if (lock.users === 0) locks.delete(appId);
        }),
    );
}
