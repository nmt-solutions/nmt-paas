import "server-only";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { database } from "@repo/database";
import { and, eq, gt, inArray, lte, ne } from "@repo/database/drizzle-orm";
import {
  ComputeExtensions as extensions,
  MonthlyComputeGrants as grants,
  ResourceStarts as starts,
} from "@repo/database/schema";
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

export function includedRemaining(
  grant: Pick<
    typeof grants.$inferSelect,
    "usedMilliCuMs" | "purchasedUsedMilliCuMs" | "includedMilliCuMs"
  >,
) {
  const includedUsage = grant.usedMilliCuMs - grant.purchasedUsedMilliCuMs;
  return Math.max(0, grant.includedMilliCuMs - includedUsage);
}

function priorCommitments(holds: Start[], monthStart: string) {
  const pending = new Map<string, number>();
  for (const item of holds) {
    if (!item.execution || item.workload === "maintenance") continue;
    const month = issueMonth(item.execution.issuedAt);
    if (month >= monthStart) continue;
    pending.set(month, amount((pending.get(month) ?? 0) + budget(item)));
  }
  return pending;
}

// Older signed leases have first claim on their own included grant and
// expiring purchases. Only the part backed by still-valid extensions
// competes with the new month. Recompute under the owner lock so cleanup
// releases unused time atomically, without copying or refunding credits.
export async function extensionFunds(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
  holds: Start[],
) {
  const pending = priorCommitments(holds, monthStart);
  const months = [...pending.keys()].sort();
  const rows = await tx
    .select()
    .from(extensions)
    .where(
      and(
        eq(extensions.ownerId, ownerId),
        lte(extensions.monthStart, monthStart),
        gt(extensions.expiresOn, months[0] ?? monthStart),
        gt(extensions.grantedMilliCuMs, extensions.spentMilliCuMs),
      ),
    )
    .orderBy(extensions.expiresOn, extensions.grantedAt, extensions.purchaseId);
  const funds = rows.map((row) => ({
    ...row,
    reserved: 0,
    available: row.grantedMilliCuMs - row.spentMilliCuMs,
  }));
  if (months.length === 0 || funds.length === 0) return funds;

  const prior = await tx
    .select()
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), inArray(grants.monthStart, months)))
    .orderBy(grants.monthStart);
  if (prior.length !== months.length)
    throw new Error("Missing earlier compute grant");
  for (const grant of prior) {
    const month = grant.monthStart;
    const includedLeft = includedRemaining(grant);
    let needed = pending.get(month)! - includedLeft;
    for (const fund of funds) {
      if (needed <= 0) break;
      if (fund.monthStart > month || fund.expiresOn <= month) continue;
      const held = Math.min(fund.available, needed);
      fund.available -= held;
      fund.reserved += held;
      needed -= held;
    }
  }
  return funds.filter((row) => row.expiresOn > monthStart);
}

export async function reservedCompute(
  tx: Transaction,
  ownerId: string,
  holds: Start[],
  monthStart: string,
) {
  let reserved = 0;
  let earlier = false;
  for (const item of holds) {
    // Hardware remains occupied across midnight. Only unissued starts can
    // still draw on the new grant. Late observations settle the old one.
    if (item.execution && issueMonth(item.execution.issuedAt) !== monthStart) {
      earlier = true;
      continue;
    }
    reserved += budget(item);
  }
  if (earlier) {
    const funds = await extensionFunds(tx, ownerId, monthStart, holds);
    for (const fund of funds) reserved += fund.reserved;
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
