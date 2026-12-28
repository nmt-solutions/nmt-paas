import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database, type Transaction } from "@repo/database";
import { retainedObjectBytes } from "@repo/database/access-layer/object-storage";
import { backupUsage } from "./postgres-backups";
import { plansOnly } from "../config/billing-policy";
import { backupPolicy } from "./postgres-backup-policy";
import { outboundBytes } from "./public-transfer";
import { and, eq, lte, sql } from "@repo/database/drizzle-orm";
import {
  ComputeExtensions as extensions,
  ExecutionUsage as usage,
  MonthlyComputeGrants as grants,
  Projects,
  ProjectServices,
  type ResourceStarts,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { billingPlan, catalog, planNames, planTerms } from "./platform-catalog";
import { planSizes, RuntimeEvidence } from "./hardware-profiles";
import { accountAllocation } from "./capacity-policy";
import {
  accountHardware,
  persistentBytes,
  queueUsage,
  waitingStarts,
} from "./account-capacity";
import {
  collectionStatus,
  effectivePlan,
  openRenewalMonth,
} from "./renewal-grace";
import {
  extensionFunds,
  includedRemaining,
  issueMonth,
  ownerReservations,
  reservedCompute,
} from "./compute-reservations";

export { effectivePlan };

const milliCuMsPerCuHour = catalog.units.oneCuHourInMilliCuMilliseconds;

export class AccountUnavailable extends Schema.TaggedError<AccountUnavailable>()(
  "AccountUnavailable",
  {},
) {}

export const utcMonth = sql<string>`date_trunc('month',clock_timestamp() at time zone 'UTC')::date::text`;

// Sample the same clock as the workers after waiting for the owner lock.
export async function currentMonth(tx: Transaction, ownerId: string) {
  const [clock] = await tx
    .select({ month: utcMonth })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId));
  if (!clock) throw new AccountUnavailable();
  return clock.month;
}

export async function lockAccountPlan(tx: Transaction, ownerId: string) {
  await tx
    .insert(accounts)
    .values({ ownerId, plan: "Free" })
    .onConflictDoNothing();

  const [account] = await tx
    .select({ plan: accounts.plan, expires: accounts.planExpiresOn })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId))
    .for("update");
  if (!account) {
    throw new AccountUnavailable();
  }
  if (!account.expires) {
    return { plan: account.plan, terms: planTerms(account.plan) };
  }
  const monthStart = await currentMonth(tx, ownerId);
  if (account.expires !== monthStart) {
    const plan = account.expires < monthStart ? "Free" : account.plan;
    return { plan, terms: planTerms(plan), monthStart };
  }
  const plan = await openRenewalMonth(tx, ownerId, monthStart);
  return { plan, terms: planTerms(plan), monthStart };
}

// Keep both sides qualified in single-table Drizzle projections. The month
// belongs to the grant being examined, including at a late schedule poll.
const remainingExtensions = sql<number>`(
    select coalesce(sum(e."grantedMilliCuMs" - e."spentMilliCuMs"), 0)
    from ${extensions} e
    where e."ownerId" = "MonthlyComputeGrants"."ownerId"
      and e."monthStart" <= "MonthlyComputeGrants"."monthStart"
      and e."expiresOn" > "MonthlyComputeGrants"."monthStart"
  )`.mapWith(Number);

export const grantExhausted = sql<boolean>`(
  ${grants.usedMilliCuMs} - ${grants.purchasedUsedMilliCuMs} >= ${grants.includedMilliCuMs}
  and ${remainingExtensions} = 0
)`;

// Call only after lockAccountPlan, including when opening a new UTC month.
export async function lockGrant(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
  monthlyCuHours: number,
) {
  // A worker may have sampled a later month after selecting hardware.
  // Retry admission on current terms instead of opening a paid grant for
  // a period that the original Order never covered.
  let provisional = false;
  if (monthlyCuHours > catalog.plans.free.monthlyCuHours) {
    const [account] = await tx
      .select({ plan: effectivePlan, expires: accounts.planExpiresOn })
      .from(accounts)
      .where(eq(accounts.ownerId, ownerId));
    if (
      !account ||
      (account.expires &&
        account.expires <= monthStart &&
        (account.expires !== monthStart ||
          planTerms(account.plan).monthlyCuHours !== monthlyCuHours))
    ) {
      throw new AccountUnavailable();
    }
    provisional = account.expires === monthStart;
  }
  await tx
    .insert(grants)
    .values({
      ownerId,
      monthStart,
      catalogVersion: catalog.catalogVersion,
      includedMilliCuMs: monthlyCuHours * milliCuMsPerCuHour,
      renewalState: provisional ? "provisional" : null,
    })
    .onConflictDoNothing();

  // A separate statement sees the winner of a concurrent insert under
  // READ COMMITTED. Never update a grant just to return its usage.
  const [balance] = await tx
    .select({ grant: grants, purchased: remainingExtensions })
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), eq(grants.monthStart, monthStart)))
    .for("update");

  if (!balance) {
    throw new AccountUnavailable();
  }

  const { grant, purchased } = balance;
  const includedLeft = includedRemaining(grant);
  const remaining = includedLeft + purchased;
  if (!Number.isSafeInteger(remaining)) throw new AccountUnavailable();

  return {
    renewalState: grant.renewalState,
    included: grant.includedMilliCuMs,
    used: grant.usedMilliCuMs,
    includedLeft,
    purchased,
    remaining,
  };
}

async function spendExtensions(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
  amount: number,
) {
  if (amount <= 0) return 0;

  const holds = await ownerReservations(tx, ownerId);
  const funds = await extensionFunds(tx, ownerId, monthStart, holds);
  let spent = 0;
  for (const fund of funds) {
    const cost = Math.min(amount - spent, fund.available);
    if (cost === 0) continue;

    await tx
      .update(extensions)
      .set({ spentMilliCuMs: fund.spentMilliCuMs + cost })
      .where(
        and(
          eq(extensions.ownerId, ownerId),
          eq(extensions.purchaseId, fund.purchaseId),
        ),
      );

    spent += cost;
    if (spent === amount) break;
  }
  return spent;
}

// Admission bounds every guest to one UTC grant. A later cleanup receipt
// still belongs to that grant. The caller holds the account and execution.
export async function recordUsage(
  tx: Transaction,
  request: typeof ResourceStarts.$inferSelect,
  runningMs: number,
) {
  const { ownerId, projectId, serviceId, workload, hardware, execution } =
    request;
  if (!execution || workload === "maintenance") throw new AccountUnavailable();
  const monthStart = issueMonth(execution.issuedAt);
  const grantKey = and(
    eq(grants.ownerId, ownerId),
    eq(grants.monthStart, monthStart),
  );
  // Four decimal GB per CU means four million bytes per milli-CU.
  const milliCu = Math.max(
    hardware.cpuMillicores,
    hardware.memoryBytes / 4_000_000,
  );
  const { executionId } = execution;
  const key = and(
    eq(usage.ownerId, ownerId),
    eq(usage.executionId, executionId),
  );
  // The account lock serializes observations. The durable total also fences
  // replays after restoring an older copy of the operation or losing a reply.
  const [prior] = await tx.select().from(usage).where(key);
  // If the detail row is older instead, the grant may already include the
  // missing milliseconds. Leave the reservation held until they reconcile.
  const chargedMs = prior?.runningMs ?? 0;
  if ((execution.runningMs ?? 0) > chargedMs) throw new AccountUnavailable();
  if (
    prior &&
    (prior.monthStart !== monthStart ||
      prior.projectId !== projectId ||
      prior.serviceId !== serviceId ||
      prior.workload !== workload ||
      prior.milliCu !== milliCu ||
      prior.runningMs > runningMs)
  )
    throw new AccountUnavailable();
  const amount = milliCu * (runningMs - chargedMs);
  if (
    milliCu !== hardware.milliCu ||
    !Number.isSafeInteger(milliCu) ||
    !Number.isSafeInteger(amount)
  ) {
    throw new AccountUnavailable();
  }
  if (amount === 0) {
    const [balance] = await tx
      .select({ exhausted: grantExhausted })
      .from(grants)
      .where(grantKey);
    if (!balance) throw new AccountUnavailable();
    return balance.exhausted;
  }

  const [grant] = await tx.select().from(grants).where(grantKey).for("update");
  if (!grant) throw new AccountUnavailable();

  // Keep all signed usage, even when an adjustment has left less than
  // the original authorization. Never charge a later month's purchase.
  const purchased = await spendExtensions(
    tx,
    ownerId,
    monthStart,
    amount - includedRemaining(grant),
  );

  if (prior) {
    await tx.update(usage).set({ runningMs }).where(key);
  } else {
    await tx.insert(usage).values({
      executionId,
      ownerId,
      monthStart,
      projectId,
      serviceId,
      workload,
      milliCu,
      runningMs,
    });
  }
  const [updated] = await tx
    .update(grants)
    .set({
      usedMilliCuMs: sql`${grants.usedMilliCuMs} + ${amount}::bigint`,
      purchasedUsedMilliCuMs: sql`${grants.purchasedUsedMilliCuMs} + ${purchased}::bigint`,
    })
    .where(grantKey)
    .returning({ exhausted: grantExhausted });
  if (!updated) throw new AccountUnavailable();
  return updated.exhausted;
}

async function monthlyUsage(
  tx: Transaction,
  ownerId: string,
  monthStart: string,
  usedMilliCuMs: number,
) {
  const rows = await tx
    .select({
      projectId: usage.projectId,
      projectName: Projects.name,
      serviceId: usage.serviceId,
      name: ProjectServices.name,
      workload: usage.workload,
      usedMilliCuMs:
        sql<number>`sum(${usage.milliCu} * ${usage.runningMs})`.mapWith(Number),
    })
    .from(usage)
    .leftJoin(
      Projects,
      and(eq(Projects.id, usage.projectId), eq(Projects.userId, ownerId)),
    )
    .leftJoin(
      ProjectServices,
      and(
        eq(ProjectServices.id, usage.serviceId),
        eq(ProjectServices.projectId, Projects.id),
        eq(ProjectServices.createdBy, ownerId),
      ),
    )
    .where(and(eq(usage.ownerId, ownerId), eq(usage.monthStart, monthStart)))
    .groupBy(
      usage.projectId,
      Projects.name,
      usage.serviceId,
      ProjectServices.name,
      usage.workload,
    )
    .orderBy(
      Projects.name,
      usage.projectId,
      ProjectServices.name,
      usage.serviceId,
      usage.workload,
    );

  type Resource = Omit<(typeof rows)[number], "projectId" | "projectName">;
  const projects: {
    id: number;
    name: string | null;
    usedMilliCuMs: number;
    resources: Resource[];
  }[] = [];
  let unattributedMilliCuMs = usedMilliCuMs;
  for (const { projectId, projectName, ...resource } of rows) {
    let project = projects.at(-1);
    if (project?.id !== projectId) {
      project = {
        id: projectId,
        name: projectName,
        usedMilliCuMs: 0,
        resources: [],
      };
      projects.push(project);
    }
    project.resources.push(resource);
    project.usedMilliCuMs += resource.usedMilliCuMs;
    unattributedMilliCuMs -= resource.usedMilliCuMs;
  }
  // Earlier grants only contain an account total. Keep that balance separate.
  return { usedMilliCuMs, unattributedMilliCuMs, projects };
}

function currentGrant(ownerId: string, evidence: unknown) {
  return database.transaction(async (tx) => {
    const account = await lockAccountPlan(tx, ownerId);
    const monthStart = account.monthStart ?? (await currentMonth(tx, ownerId));
    const grant = await lockGrant(
      tx,
      ownerId,
      monthStart,
      account.terms.monthlyCuHours,
    );
    const breakdown = await monthlyUsage(tx, ownerId, monthStart, grant.used);
    const purchases = await tx
      .select()
      .from(extensions)
      .where(
        and(
          eq(extensions.ownerId, ownerId),
          lte(extensions.monthStart, monthStart),
        ),
      )
      .orderBy(
        extensions.expiresOn,
        extensions.grantedAt,
        extensions.purchaseId,
      );
    const history = purchases.map((row) => {
      const expired = row.expiresOn <= monthStart;
      return {
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(row.expiresOn)),
        carryForwardMonths: row.carryForwardMonths,
        grantedMilliCuMs: row.grantedMilliCuMs,
        spentMilliCuMs: row.spentMilliCuMs,
        remainingMilliCuMs: expired
          ? 0
          : row.grantedMilliCuMs - row.spentMilliCuMs,
        expired,
      };
    });
    const holds = await ownerReservations(tx, ownerId);
    const allocation = accountAllocation(holds);
    const hardware = await accountHardware(
      tx,
      ownerId,
      account.terms,
      evidence,
    );
    const persistent = Number(await persistentBytes(tx, ownerId));
    const objects = Number(await retainedObjectBytes(tx, ownerId));
    const backups = await backupUsage(tx, ownerId);
    const outbound = await outboundBytes(tx, ownerId, monthStart);
    const waiting = await waitingStarts(tx, ownerId);
    const queue = await queueUsage(tx, ownerId);
    if (!queue) {
      throw new AccountUnavailable();
    }

    const reservedMilliCuMs = await reservedCompute(
      tx,
      ownerId,
      holds,
      monthStart,
    );
    const availableMilliCuMs = Math.max(0, grant.remaining - reservedMilliCuMs);
    return {
      ...account,
      ...grant,
      monthStart,
      exhausted: grant.remaining === 0,
      extensions: history,
      usage: breakdown,
      hardware,
      capacity: {
        activeCu: allocation.active / 1000,
        steadyCu: allocation.steady / 1000,
        builds: allocation.builds,
        attempts: allocation.attempts,
        scratchBytes: allocation.scratch,
        persistentBytes: persistent,
        objectBytes: objects,
        backupBytes: backups.bytes,
        backupSpaceAvailable: backupPolicy(account.plan, backups.now, backups)
          .canCapture,
        outboundBytes: outbound,
        waiting,
        queueSlots: queue.count,
        queueBytes: queue.bytes,
      },
      balance: { reservedMilliCuMs, availableMilliCuMs },
    };
  });
}

export const accountPlan = Effect.fn("accountPlan")(function* (
  ownerId: string,
) {
  const evidence = yield* RuntimeEvidence;
  const grant = yield* Effect.tryPromise({
    try: () => currentGrant(ownerId, evidence),
    catch: () => new AccountUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new AccountUnavailable()),
    }),
  );

  const { terms, monthStart } = grant;
  const start = DateTime.makeUnsafe(monthStart);
  return {
    plan: grant.plan,
    plansOnly,
    collection: collectionStatus(grant.renewalState, start),
    limits: {
      maxActiveCu: terms.maxActiveCu,
      maxQueuedRuns: terms.maxQueuedRuns,
      maxQueuedPayloadBytes: terms.maxQueuedPayloadBytes,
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
    includedRemainingMilliCuMs: grant.includedLeft,
    purchasedRemainingMilliCuMs: grant.purchased,
    usedCuHours: grant.used / milliCuMsPerCuHour,
    exhausted: grant.exhausted,
    extensions: grant.extensions,
    billingPlans: planNames.map((name) => ({
      ...billingPlan(name),
      ...planSizes(planTerms(name)),
    })),
    extensionPacks: plansOnly
      ? []
      : catalog.providers.billing.extensionPackCuHours,
    usage: grant.usage,
    hardware: grant.hardware,
    capacity: grant.capacity,
    balance: grant.balance,
    monthStart,
    resetsAt: DateTime.formatIso(DateTime.add(start, { months: 1 })),
  };
});
