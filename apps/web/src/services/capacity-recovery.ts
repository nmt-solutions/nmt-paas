import "server-only";
import * as Effect from "effect/Effect";
import {
  autoscalePostgres,
  dispatchReleases,
  reconcileExecutions,
} from "./bounded-executions";
import { retryWaitingStarts } from "./resource-starts";

const recovery = globalThis as typeof globalThis & {
  capacityRecoveryStarted?: boolean;
};

export function startCapacityRecovery() {
  if (recovery.capacityRecoveryStarted) return;
  recovery.capacityRecoveryStarted = true;
  async function check() {
    try {
      await Effect.runPromise(retryWaitingStarts());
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
  void check();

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
  void dispatch();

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
  void scale();

  // A partitioned node must not stall admission for other owners.
  async function reconcile() {
    try {
      await Effect.runPromise(reconcileExecutions());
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
