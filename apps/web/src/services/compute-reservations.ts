import "server-only";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { database } from "@repo/database";
import { and, eq, inArray, ne } from "@repo/database/drizzle-orm";
import { ResourceStarts as starts } from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";

type Start = typeof starts.$inferSelect;
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
const limits = catalog.executionDefaults;
export const leaseMs = limits.executionLeaseSeconds * 1000;
const overlapMs = limits.releaseOverlapMaximumSeconds * 1000;
const amount = Schema.decodeUnknownSync(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
);

// Read after the account lock. Exclude only the request whose authority
// is being replaced in this transaction.
export function ownerReservations(
  tx: Transaction,
  ownerId: string,
  exclude?: string,
) {
  return tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, ownerId),
        exclude ? ne(starts.requestId, exclude) : undefined,
        inArray(starts.state, ["reserved", "recovery"]),
      ),
    );
}

export function issueMonth(issuedAt: number) {
  const issued = DateTime.makeUnsafe(issuedAt);
  return DateTime.formatIsoDateUtc(DateTime.startOf(issued, "month"));
}

export function reservedCompute(holds: Start[], monthStart: string) {
  let reserved = 0;
  for (const item of holds) {
    // Hardware remains occupied across midnight. Only unissued starts can
    // still draw on the new grant. Late observations settle the old one.
    if (item.execution && issueMonth(item.execution.issuedAt) !== monthStart)
      continue;
    reserved += budget(item);
  }
  return amount(reserved);
}

// Use the same window when taking hardware and when issuing authority.
// A task's reservation and its bounded command commit in one transaction.
export function initialWindowMs(request: Start, taskTimeoutMs?: number) {
  if (request.workload === "maintenance") return 0;
  if (request.workload === "database") return leaseMs;
  if (taskTimeoutMs !== undefined) return Math.min(taskTimeoutMs, leaseMs);
  if (request.release) {
    if (request.workload !== "build") return overlapMs;
    const profile = Object.entries(catalog.buildProfiles).find(
      ([id]) => id === request.hardware.profileId,
    )?.[1];
    if (!profile) throw new Error("Unknown build profile");
    return profile.timeoutSeconds * 1000;
  }
  // A standalone hardware request authorizes only the bounded VM check.
  const seconds =
    request.workload === "customer-hook-attempt"
      ? Math.min(120, planTerms(request.plan).maxHookSeconds)
      : 120;
  return seconds * 1000;
}

export function budget(item: Start, leaseEnd?: number) {
  if (item.workload === "maintenance") return 0;
  const run = item.execution;
  if (!run) return amount(item.hardware.milliCu * initialWindowMs(item));
  const end =
    item.workload === "build" && item.release
      ? run.expiresAt
      : Math.min(run.expiresAt, leaseEnd ?? run.leaseExpiresAt);
  const successor = run.resizeHold
    ? amount(run.resizeHold.milliCu) * (run.postgres ? leaseMs : overlapMs)
    : 0;
  // A damaged interval must never offset a sibling's hold or turn the
  // comparison into a NaN check. Only confirmed time reduced the grant.
  const unchargedMs = amount(end - run.issuedAt - amount(run.runningMs ?? 0));
  return amount(item.hardware.milliCu * unchargedMs + successor);
}
