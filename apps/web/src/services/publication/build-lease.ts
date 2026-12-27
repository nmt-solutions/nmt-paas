import type { Execution } from "@repo/database/schema";

type Observation = Pick<
  Execution,
  | "state"
  | "pending"
  | "stopRequested"
  | "guestChanged"
  | "bootId"
  | "credentialId"
  | "leaseIssuedAt"
  | "leaseExpiresAt"
  | "heartbeatAt"
>;

// The DB records a proposed extension before the node replies. Only an
// attested heartbeat for that lease can extend an existing connection.
export function watchBuildLease(
  scope: Pick<Execution, "issuedAt" | "expiresAt" | "leaseExpiresAt">,
  now: () => number,
  read: () => Promise<Observation>,
) {
  const controller = new AbortController();
  const leaseDuration = scope.leaseExpiresAt - scope.issuedAt;
  let deadline = Math.min(scope.leaseExpiresAt, scope.expiresAt);
  let expiry: ReturnType<typeof setTimeout>;
  let check: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let closed = false;

  function schedule() {
    const remaining = deadline - now();
    if (remaining <= 0) {
      controller.abort();
      return;
    }
    expiry = setTimeout(() => controller.abort(), remaining);
    if (deadline === scope.expiresAt) return;
    // Short builds require no extra reads. A heartbeat may be in flight
    // near expiry, so leave time to check its confirmation again.
    check = setTimeout(
      () => {
        pending = refresh();
      },
      Math.max(0, remaining - 30_000),
    );
  }

  async function refresh() {
    try {
      const run = await read();
      if (closed || controller.signal.aborted) return;
      const current = now();
      if (
        current >= deadline ||
        run.stopRequested ||
        run.guestChanged ||
        run.state !== "running" ||
        !run.bootId ||
        !run.credentialId ||
        !Number.isSafeInteger(run.leaseIssuedAt) ||
        !Number.isSafeInteger(run.leaseExpiresAt) ||
        run.leaseExpiresAt - run.leaseIssuedAt !== leaseDuration ||
        run.leaseIssuedAt > current ||
        run.leaseIssuedAt >= deadline ||
        run.leaseExpiresAt < deadline
      ) {
        controller.abort();
        return;
      }
      if (
        run.pending ||
        !run.heartbeatAt ||
        !Number.isSafeInteger(run.heartbeatAt) ||
        run.heartbeatAt < run.leaseIssuedAt ||
        run.leaseExpiresAt === deadline
      ) {
        if (deadline - current > 5_000) {
          check = setTimeout(() => {
            pending = refresh();
          }, 5_000);
        }
        return;
      }
      // Keep the old cutoff armed during the read. A slow database or
      // a late reply must never extend an already expired session.
      clearTimeout(expiry);
      deadline = Math.min(scope.expiresAt, run.leaseExpiresAt);
      schedule();
    } catch {
      // Publication can commit while a check waits for the same row.
      // Closing joins that read without cancelling the completed receipt.
      if (!closed) controller.abort();
    }
  }

  schedule();
  return {
    signal: controller.signal,
    async close() {
      closed = true;
      clearTimeout(expiry);
      clearTimeout(check);
      await pending;
    },
  };
}
