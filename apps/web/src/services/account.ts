import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  ExecutionUsage as usage,
  MonthlyComputeGrants as grants,
  Projects,
  ProjectServices,
  type ResourceStarts,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { catalog, planNames, planTerms } from "./platform-catalog";
import {
  issueMonth,
  ownerReservations,
  reservedCompute,
} from "./compute-reservations";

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
  const balance = {
    exhausted: sql<boolean>`${grants.usedMilliCuMs} >= ${grants.includedMilliCuMs}`,
  };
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
    const [grant] = await tx.select(balance).from(grants).where(grantKey);
    if (!grant) throw new AccountUnavailable();
    return grant.exhausted;
  }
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
    .set({ usedMilliCuMs: sql`${grants.usedMilliCuMs} + ${amount}::bigint` })
    .where(grantKey)
    .returning(balance);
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

function currentGrant(ownerId: string, monthStart: string) {
  return database.transaction(async (tx) => {
    const account = await lockAccountPlan(tx, ownerId);
    const grant = await lockGrant(
      tx,
      ownerId,
      monthStart,
      account.terms.monthlyCuHours,
    );
    const breakdown = await monthlyUsage(tx, ownerId, monthStart, grant.used);
    const holds = await ownerReservations(tx, ownerId);
    const reservedMilliCuMs = reservedCompute(holds, monthStart);
    const availableMilliCuMs = Math.max(
      0,
      grant.included - grant.used - reservedMilliCuMs,
    );
    return {
      ...account,
      ...grant,
      usage: breakdown,
      balance: { reservedMilliCuMs, availableMilliCuMs },
    };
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
    exhausted: grant.used >= grant.included,
    billingPlans: planNames.map((name) => ({
      name,
      monthlyCuHours: planTerms(name).monthlyCuHours,
    })),
    usage: grant.usage,
    balance: grant.balance,
    monthStart,
    resetsAt: DateTime.formatIso(DateTime.add(start, { months: 1 })),
  };
});
