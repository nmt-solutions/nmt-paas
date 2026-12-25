import "server-only";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  autoscalePostgres,
  dispatchReleases,
  reconcileExecutions,
  restoreQuotaStops,
} from "./bounded-executions";
import { retryWaitingStarts } from "./resource-starts";

// Delay after completion so one slow pass cannot overlap its successor.
export function repeatRecovery<A, E>(
  pass: Effect.Effect<A, E>,
  delayMs: number,
  warning: string,
) {
  return pass.pipe(
    Effect.catchCause(() => Effect.logWarning(warning)),
    Effect.repeat(Schedule.spaced(delayMs)),
    Effect.asVoid,
  );
}

export function capacityRecovery(publicWorkloads: boolean) {
  const workers = [
    // Quota stops and cleanup remain available with admission closed.
    repeatRecovery(
      reconcileExecutions(publicWorkloads ? "all" : "cleanupOnly"),
      1000,
      "Execution cleanup unavailable. Hardware remains held.",
    ),
  ];
  if (publicWorkloads) {
    workers.push(
      repeatRecovery(
        retryWaitingStarts().pipe(Effect.andThen(restoreQuotaStops())),
        5000,
        "Capacity checks unavailable. Waiting requests will be retried.",
      ),
      repeatRecovery(
        dispatchReleases(),
        1000,
        "Release dispatch unavailable. Reservations remain held.",
      ),
      repeatRecovery(
        autoscalePostgres(),
        2000,
        "Database sizing unavailable. Current sizes remain reserved.",
      ),
    );
  }
  return workers;
}
