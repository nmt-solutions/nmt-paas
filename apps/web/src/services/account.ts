import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq } from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
} from "@repo/database/schema";

// Snapshot the published Free terms when a new monthly period begins.
const freePlan = {
  name: "Free",
  catalogVersion: "2026-11-07.3",
  monthlyCuHours: 200,
  limits: {
    maxActiveCu: 4,
    maxSteadyLongLivedCu: 3,
    maxConcurrentBuilds: 1,
    maxConcurrentTasksAndHooks: 1,
    maxPersistentDataBytes: 2_000_000_000,
    maxArtifactAndTaskObjectBytes: 2_000_000_000,
    maxBackupObjectBytes: 8_000_000_000,
    maxActiveScratchBytes: 3_000_000_000,
    monthlyPublicEgressBytes: 5_000_000_000,
    serviceCreationsPerHour: 10,
    managementRequestsPerMinute: 120,
  },
};
const milliCuMsPerCuHour = 3_600_000_000;

export class AccountUnavailable extends Schema.TaggedError<AccountUnavailable>()(
  "AccountUnavailable",
  {},
) {}

function currentGrant(ownerId: string, monthStart: string) {
  return database.transaction(async (tx) => {
    await tx
      .insert(accounts)
      .values({ ownerId, plan: freePlan.name })
      .onConflictDoNothing();

    await tx
      .insert(grants)
      .values({
        ownerId,
        monthStart,
        catalogVersion: freePlan.catalogVersion,
        includedMilliCuMs: freePlan.monthlyCuHours * milliCuMsPerCuHour,
      })
      .onConflictDoNothing();

    // A separate statement sees the winner of a concurrent insert under
    // READ COMMITTED. Never update a grant just to return its usage.
    const [grant] = await tx
      .select({
        plan: accounts.plan,
        included: grants.includedMilliCuMs,
        used: grants.usedMilliCuMs,
      })
      .from(accounts)
      .innerJoin(grants, eq(grants.ownerId, accounts.ownerId))
      .where(
        and(eq(accounts.ownerId, ownerId), eq(grants.monthStart, monthStart)),
      );

    if (!grant) {
      throw new AccountUnavailable();
    }
    return grant;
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

  return {
    plan: grant.plan,
    limits: freePlan.limits,
    includedCuHours: grant.included / milliCuMsPerCuHour,
    usedCuHours: grant.used / milliCuMsPerCuHour,
    monthStart,
    resetsAt: DateTime.formatIso(DateTime.add(start, { months: 1 })),
  };
});
