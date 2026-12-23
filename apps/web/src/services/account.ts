import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";

const milliCuMsPerCuHour = catalog.units.oneCuHourInMilliCuMilliseconds;

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export class AccountUnavailable extends Schema.TaggedError<AccountUnavailable>()(
  "AccountUnavailable",
  {},
) {}

export async function lockAccountPlan(tx: Transaction, ownerId: string) {
  await tx
    .insert(accounts)
    .values({ ownerId, plan: "Free" })
    .onConflictDoNothing();

  const [account] = await tx
    .select({ plan: accounts.plan })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId))
    .for("update");
  if (!account) {
    throw new AccountUnavailable();
  }
  return { plan: account.plan, terms: planTerms(account.plan) };
}

// Call only after lockAccountPlan, including when opening a new UTC month.
export async function lockGrant(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
  monthlyCuHours: number,
) {
  await tx
    .insert(grants)
    .values({
      ownerId,
      monthStart,
      catalogVersion: catalog.catalogVersion,
      includedMilliCuMs: monthlyCuHours * milliCuMsPerCuHour,
    })
    .onConflictDoNothing();

  // A separate statement sees the winner of a concurrent insert under
  // READ COMMITTED. Never update a grant just to return its usage.
  const [grant] = await tx
    .select({
      included: grants.includedMilliCuMs,
      used: grants.usedMilliCuMs,
    })
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), eq(grants.monthStart, monthStart)))
    .for("update");

  if (!grant) {
    throw new AccountUnavailable();
  }
  return grant;
}

// A production guest's hard deadline is inside its original UTC grant.
// Charge that grant even if cleanup is confirmed in a later month. The
// caller holds the account and releases this execution in the same commit.
export async function recordAppUsage(
  tx: Transaction,
  ownerId: string,
  issuedAt: number,
  milliCu: number,
  runningMs: number,
) {
  const usage = milliCu * runningMs;
  if (!usage) return;
  const period = sql`date_trunc('month', to_timestamp(${issuedAt}::double precision / 1000) at time zone 'UTC')::date`;
  const [updated] = await tx
    .update(grants)
    .set({ usedMilliCuMs: sql`${grants.usedMilliCuMs} + ${usage}::bigint` })
    .where(and(eq(grants.ownerId, ownerId), eq(grants.monthStart, period)))
    .returning({
      exhausted: sql<boolean>`${grants.usedMilliCuMs} >= ${grants.includedMilliCuMs}`,
    });
  if (!updated) throw new AccountUnavailable();
  return updated.exhausted;
}

function currentGrant(ownerId: string, monthStart: string) {
  return database.transaction(async (tx) => {
    const account = await lockAccountPlan(tx, ownerId);
    const grant = await lockGrant(
      tx,
      ownerId,
      monthStart,
      account.terms.monthlyCuHours,
    );
    return { ...account, ...grant };
  });
}

export const accountPlan = Effect.fn("accountPlan")(function* (
  ownerId: string,
) {
  const now = yield* DateTime.now;
  const start = DateTime.startOf(now, "month");
  const monthStart = DateTime.formatIsoDateUtc(start);
  const grant = yield* Effect.tryPromise({
    try: () => currentGrant(ownerId, monthStart),
    catch: () => new AccountUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new AccountUnavailable()),
    }),
  );

  const { terms } = grant;
  return {
    plan: grant.plan,
    limits: {
      maxActiveCu: terms.maxActiveCu,
      maxSteadyLongLivedCu: terms.maxSteadyLongLivedCu,
      maxConcurrentBuilds: terms.maxConcurrentBuilds,
      maxConcurrentTasksAndHooks: terms.maxConcurrentTasksAndHooks,
      maxPersistentDataBytes: terms.maxPersistentDataBytes,
      maxArtifactAndTaskObjectBytes: terms.maxArtifactAndTaskObjectBytes,
      maxBackupObjectBytes: terms.maxBackupObjectBytes,
      maxActiveScratchBytes: terms.maxActiveScratchBytes,
      monthlyPublicEgressBytes: terms.monthlyPublicEgressBytes,
      maxPublicEgressMbpsPerInstance: terms.maxPublicEgressMbpsPerInstance,
      serviceCreationsPerHour: terms.serviceCreationsPerHour,
      managementRequestsPerMinute: terms.managementRequestsPerMinute,
    },
    includedCuHours: grant.included / milliCuMsPerCuHour,
    usedCuHours: grant.used / milliCuMsPerCuHour,
    monthStart,
    resetsAt: DateTime.formatIso(DateTime.add(start, { months: 1 })),
  };
});
