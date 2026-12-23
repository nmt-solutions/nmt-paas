import "server-only";
import * as Effect from "effect/Effect";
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
}
