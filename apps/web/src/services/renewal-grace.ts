import "server-only";
import * as DateTime from "effect/DateTime";
import type { database } from "@repo/database";
import { and, eq, or, sql } from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
} from "@repo/database/schema";
import {
  beforeDeadline,
  effectivePlan,
  gracePlan,
  withinGrace,
} from "@repo/database/access-layer/effective-plan";
import { catalog, planTerms } from "./platform-catalog";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
const graceHours = catalog.providers.billing.renewalGraceHours;
const units = catalog.units.oneCuHourInMilliCuMilliseconds;

export function collectionStatus(
  state: typeof grants.$inferSelect.renewalState,
  start: DateTime.Utc,
) {
  if (!state) return null;
  return {
    state,
    deadline: DateTime.formatIso(DateTime.add(start, { hours: graceHours })),
  };
}

export { effectivePlan, withinGrace };

// The first observer may arrive after expiry. Keep a durable explanation
// for this month without ever making the provisional amount available.
export async function openRenewalMonth(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
) {
  const [current] = await tx
    .select({ eligible: gracePlan, open: beforeDeadline })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId));
  const plan = current?.open && current.eligible ? current.eligible : "Free";
  if (current?.eligible) {
    await tx
      .insert(grants)
      .values({
        ownerId,
        monthStart,
        catalogVersion: catalog.catalogVersion,
        renewalState: current.open ? "provisional" : "fallback",
        includedMilliCuMs: planTerms(plan).monthlyCuHours * units,
      })
      .onConflictDoNothing();
  }
  if (plan === "Free") await endGrace(tx, ownerId, monthStart);
  return plan;
}

// Cleanup runs even when admission or the payment adapter is unavailable.
// Bound each pass and skip owners currently settling a payment or a lease.
export async function closeExpiredGrace(tx: Transaction) {
  const due = await tx
    .select({ ownerId: grants.ownerId, monthStart: grants.monthStart })
    .from(grants)
    .innerJoin(accounts, eq(accounts.ownerId, grants.ownerId))
    .where(
      and(
        eq(grants.renewalState, "provisional"),
        or(
          sql`not (${withinGrace(grants.monthStart)})`,
          eq(effectivePlan, "Free"),
        ),
      ),
    )
    .orderBy(grants.monthStart, grants.ownerId)
    .limit(64)
    .for("update", { of: accounts, skipLocked: true });
  for (const { ownerId, monthStart } of due) {
    await endGrace(tx, ownerId, monthStart);
  }
}

// Caller holds the owner lock. Leave consumption and extension debits intact.
export async function endGrace(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
) {
  await tx
    .update(grants)
    .set({
      renewalState: "fallback",
      includedMilliCuMs: catalog.plans.free.monthlyCuHours * units,
    })
    .where(
      and(
        eq(grants.ownerId, ownerId),
        eq(grants.monthStart, monthStart),
        eq(grants.renewalState, "provisional"),
      ),
    );
}
