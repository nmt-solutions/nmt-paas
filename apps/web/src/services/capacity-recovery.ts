import "server-only";
import * as Effect from "effect/Effect";
import {
  autoscalePostgres,
  dispatchReleases,
  reconcileExecutions,
  restoreQuotaStops,
} from "./bounded-executions";
import { retryWaitingStarts } from "./resource-starts";

const recovery = globalThis as typeof globalThis & {
  capacityRecoveryStarted?: boolean;
};

export function startCapacityRecovery({
  publicWorkloads,
}: {
  publicWorkloads: boolean;
}) {
  if (recovery.capacityRecoveryStarted) return;
  recovery.capacityRecoveryStarted = true;

  async function check() {
    try {
      await Effect.runPromise(retryWaitingStarts());
      await Effect.runPromise(restoreQuotaStops());
    } catch {
      console.warn(
        "Capacity checks unavailable. Waiting requests will be retried.",
      );
    } finally {
      setTimeout(() => {
        void check();
      }, 5000).unref();
    }
  }

  async function dispatch() {
    try {
      await Effect.runPromise(dispatchReleases());
    } catch {
      console.warn("Release dispatch unavailable. Reservations remain held.");
    } finally {
      setTimeout(() => {
        void dispatch();
      }, 1000).unref();
    }
  }

  async function scale() {
    try {
      await Effect.runPromise(autoscalePostgres());
    } catch {
      console.warn(
        "Database sizing unavailable. Current sizes remain reserved.",
      );
    } finally {
      setTimeout(() => void scale(), 2000).unref();
    }
  }

  if (publicWorkloads) {
    void check();
    void dispatch();
    void scale();
  }

  // Quota stops and task cleanup remain available with admission closed.
  // This pass never issues a start or renewal.
  const scope = publicWorkloads ? "all" : "cleanupOnly";

  async function reconcile() {
    try {
      await Effect.runPromise(reconcileExecutions(scope));
    } catch {
      console.warn("Execution cleanup unavailable. Hardware remains held.");
    } finally {
      setTimeout(() => {
        void reconcile();
      }, 1000).unref();
    }
  }
  void reconcile();
}
