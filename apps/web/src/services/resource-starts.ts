import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database, type Transaction } from "@repo/database";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQLWrapper,
} from "@repo/database/drizzle-orm";
import {
  Projects,
  MonthlyComputeGrants as grants,
  ProjectServices,
  ProvisioningOperations,
  ResourceStarts as starts,
  NodeOccupancy,
  WorkloadNodes as nodes,
  type ServiceHardware,
} from "@repo/database/schema";
import { persistentBytes } from "./account-capacity";
import { matchesAssignment } from "./execution-identity";
import {
  grantExhausted,
  lockAccountPlan,
  lockGrant,
  utcMonth,
} from "./account";
import {
  initialWindowMs,
  ownerReservations,
  reservedCompute,
} from "./compute-reservations";
import {
  accountFits,
  nodeFits,
  resizeAllocation,
  startDemands,
} from "./capacity-policy";
import {
  emptyFleet,
  hardwareChoices,
  platformHardware,
} from "./hardware-profiles";
import { capacity, fresh, inspectNode } from "./node-enrollment";
import { planMachine } from "./provisioning";
import { postgresEnabled } from "./postgres-admission";
import { withinGrace } from "./renewal-grace";
import { catalog, planTerms } from "./platform-catalog";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectUnavailable,
} from "./project-definitions";
import {
  HardwareSelection,
  HardwareTarget,
  RuntimeEvidence,
  SizeUnavailable,
  StartInProgress,
  requireIdle,
  selectedHardware,
  workload,
} from "./service-hardware";

export const StartRequest = Schema.Struct({
  ...HardwareSelection.fields,
  requestId: Schema.String.check(Schema.isUUID()),
});

export const CancelRequest = Schema.Struct({
  ...HardwareTarget.fields,
  requestId: Schema.String.check(Schema.isUUID()),
});

type Target = typeof HardwareTarget.Type;
type Start = typeof starts.$inferSelect;

export const expiredWait = and(
  inArray(starts.state, ["queued", "waiting"]),
  sql`${starts.deadline} <= clock_timestamp()`,
);

const statusTime =
  sql<number>`floor(extract(epoch from clock_timestamp())*1000)::bigint`.mapWith(
    Number,
  );

// A reload can observe the claim before the node replies. The console and
// the coordinator must agree on when an unconfirmed command can be inspected.
export function confirmationDeadline(run: NonNullable<Start["execution"]>) {
  const limits = catalog.executionDefaults;
  if (run.serviceStop && run.taskGrant) {
    const graceEnd =
      run.taskGraceUntil ??
      run.operationAt + limits.taskCancellationGraceSeconds * 1000;
    return (
      Math.max(run.operationAt, graceEnd) +
      limits.hardKillConfirmationTimeoutSeconds * 1000
    );
  }
  const grace = run.postgres
    ? limits.databaseStopGraceSeconds
    : limits.serviceStopGraceSeconds;
  const seconds =
    limits.hardKillConfirmationTimeoutSeconds + (run.serviceStop ? grace : 0);
  return run.operationAt + seconds * 1000;
}

// Keep the last signed observation for reconciliation. Once the operator
// withdraws a node, we can no longer inspect it or issue a stop to it.
export const checkStatus = {
  expiredCheck: sql<boolean>`least(
    (${starts.execution}->>'expiresAt')::bigint,
    (${starts.execution}->>'leaseExpiresAt')::bigint,
    coalesce((${starts.execution}->>'heartbeatAt')::bigint, 0) + ${catalog.executionDefaults.leaseRenewalSeconds * 1000}::bigint
  ) <= extract(epoch from clock_timestamp())*1000`,
  unavailable: sql<boolean>`${starts.state} = 'recovery' and not exists (
    select 1 from ${nodes}
    where ${nodes.id} = ${starts.nodeId}
      and ${nodes.revision} >= ${starts.nodeRevision}
      and coalesce(${starts.execution}->>'issuedNodeId', ${starts.nodeId}::text) = ${nodes.id}::text
      and ${nodes.enrolledAt} is not null and ${nodes.revokedAt} is null and ${nodes.drainingAt} is null
  )`,
};

const ownerStatus = {
  ...checkStatus,
  observedAt: statusTime,
  capacityPlanned: sql<boolean>`exists(
    select 1 from ${ProvisioningOperations}
    where ${eq(ProvisioningOperations.ownerId, starts.ownerId)}
      and ${eq(ProvisioningOperations.requestId, starts.requestId)}
      and ${ProvisioningOperations.state} in ('pending', 'uncertain')
  )`,
  nodeStatus: sql<string | null>`(
    select case when ${nodes.revokedAt} is not null then 'Node revoked'
      when ${nodes.drainingAt} is not null then 'Node draining' end
    from ${nodes} where ${nodes.id} = ${starts.nodeId}
      and ${starts.execution}->>'issuedNodeId' = ${nodes.id}::text
  )`,
};

function restoreStatus(
  run: NonNullable<Start["execution"]>,
  released: boolean,
) {
  const selection = run.postgresRestore ?? run.postgresOrigin?.selection;
  if (!selection) return;

  const { instant, createdAt } = selection;
  const upgrade = selection.upgrade && {
    from: selection.upgrade.from.version,
    to: selection.upgrade.to.version,
  };
  if (!run.postgresRestore && run.postgresRestored)
    return { state: "restored" as const, instant, createdAt, upgrade };
  if (released)
    return { state: "interrupted" as const, instant, createdAt, upgrade };
  return {
    upgrade,
    state: run.postgresRestore?.state ?? ("starting" as const),
    instant,
    createdAt,
  };
}

function status(
  request: Start & { capacityPlanned?: boolean },
  checkState?: {
    expiredCheck: boolean;
    unavailable: boolean;
    nodeStatus?: string | null;
    observedAt: number;
    retainedDatabase?: boolean;
    capacityPlanned?: boolean;
    exhausted?: boolean;
    saved?: ServiceHardware | null;
  },
) {
  const {
    requestId,
    state,
    reason,
    deadline,
    execution,
    hardware,
    release,
    workload,
    environmentId,
  } = request;
  const assignmentChanged =
    state === "recovery" && execution && !matchesAssignment(request, execution);
  const unavailable = checkState?.unavailable || assignmentChanged;
  const check = execution && {
    executionId: execution.executionId,
    generation: execution.generation,
    heartbeatAt: execution.heartbeatAt,
    leaseExpiresAt: execution.leaseExpiresAt,
    volumeId: execution.volumeId,
    postgres: execution.postgres?.version,
    nodeStatus: assignmentChanged
      ? "Assignment changed"
      : checkState?.nodeStatus,
    resizing:
      execution.postgresResize?.hardware.milliCu ??
      (execution.postgresReplacing ? hardware.milliCu : undefined),
    replacing: !!execution.postgresReplacing,
    pending: execution.pending,
    confirming:
      !!execution.pending &&
      !!checkState &&
      checkState.observedAt < confirmationDeadline(execution),
    postgresStopReason: execution.postgresStopReason,
    restore: restoreStatus(execution, state === "released"),
    upgradeRecovered:
      !!execution.postgresRecoveryOf &&
      !execution.postgresRestore &&
      execution.state === "running" &&
      !checkState?.expiredCheck &&
      !unavailable,
    state: unavailable
      ? ("unavailable" as const)
      : checkState?.expiredCheck && execution.state === "running"
        ? ("unknown" as const)
        : execution.state,
    expiresAt: execution.expiresAt,
    bootId: execution.bootId,
  };
  return {
    requestId,
    environmentId,
    state,
    reason,
    deadline,
    execution: check,
    isRelease: !!release,
    canProvisionDatabase: workload === "database" && postgresEnabled,
    retainedDatabase: !!checkState?.retainedDatabase,
    capacityPlanned:
      state === "waiting" &&
      reason === "host" &&
      !!(checkState?.capacityPlanned ?? request.capacityPlanned),
    exhausted: !!checkState?.exhausted,
    savedDatabaseSize:
      workload === "database" ? (checkState?.saved ?? hardware) : null,
  };
}

export const startStatus = Effect.fn("startStatus")(function* (
  ownerId: string,
  input: Target,
) {
  const [current] = yield* Effect.tryPromise({
    try: () =>
      database
        .select({
          start: starts,
          ...ownerStatus,
          saved: ProjectServices.hardware,
          expired: sql<boolean>`${expiredWait}`,
          exhausted: sql<boolean>`${starts.workload}='database' and ${computeExhausted}`,
          retainedDatabase: sql<boolean>`${starts.workload}='database' and exists(
            select 1 from "ResourceStarts" prior where prior."serviceId"=${starts.serviceId}
            and prior."ownerId"=${starts.ownerId} and prior."projectId"=${starts.projectId}
            and prior."environmentId"=${starts.environmentId}
            and prior.workload='database' and prior.state='released'
            and prior.execution->>'retainedVolumeId' is not null)`,
        })
        .from(starts)
        .innerJoin(Projects, eq(Projects.id, starts.projectId))
        .innerJoin(ProjectServices, eq(ProjectServices.id, starts.serviceId))
        .where(
          and(
            eq(starts.ownerId, ownerId),
            eq(starts.projectId, input.projectId),
            eq(starts.serviceId, input.serviceId),
            eq(Projects.productionEnvironmentId, starts.environmentId),
            eq(Projects.resourceStatus, "active"),
            eq(Projects.userId, ownerId),
            eq(ProjectServices.projectId, Projects.id),
            eq(ProjectServices.createdBy, ownerId),
            isNull(ProjectServices.retirement),
            input.hook
              ? eq(starts.workload, "customer-hook-attempt")
              : sql`${starts.workload} in ('frontend','backend','database','task-attempt')`,
          ),
        )
        // A cancelled replacement must not hide the serving guest's hold.
        .orderBy(
          desc(sql`${starts.state} in ('waiting','reserved','recovery')`),
          // A denied or cancelled start has no writer. Keep the last signed
          // stop and disk visible until the next reservation takes over.
          desc(
            sql`${starts.workload}='database' and ${starts.execution} is not null`,
          ),
          desc(starts.createdAt),
        )
        .limit(1),
    catch: () => new DefinitionUnavailable(),
  });
  if (!current) return null;
  return status(
    current.expired
      ? { ...current.start, state: "expired", reason: null }
      : current.start,
    current,
  );
});

async function outcome(
  tx: Transaction,
  request: Start,
  state: Start["state"],
  reason: Start["reason"],
) {
  const [result] = await tx
    .update(starts)
    // Keep the locked plan when moving between account and host waits.
    .set({ state, reason, plan: request.plan })
    .where(
      and(
        eq(starts.ownerId, request.ownerId),
        eq(starts.requestId, request.requestId),
        eq(starts.state, "waiting"),
      ),
    )
    .returning();
  if (!result) throw new DefinitionUnavailable();
  return result;
}

export { utcMonth };

export function computeExhaustedFor(ownerId: SQLWrapper) {
  // Keep the comparison nested. Drizzle strips column qualifiers from
  // single-table projections, which would bind both owner IDs to the grant.
  return sql<boolean>`exists (
  select 1 from ${grants}
  where ${eq(grants.ownerId, ownerId)}
    and ${grants.monthStart}=(${utcMonth})::date
    and ${grantExhausted}
)`;
}

export const computeExhausted = computeExhaustedFor(starts.ownerId);

export async function assessCapacity(
  ...args: Parameters<typeof checkCapacity>
) {
  const result = await checkCapacity(...args);
  // Renewals, resizes and execution checks must never initiate provisioning.
  return typeof result !== "string" && "shortfall" in result
    ? ("host" as const)
    : result;
}

async function checkCapacity(
  tx: Transaction,
  request: Start,
  evidence: unknown,
  resize?: ServiceHardware,
  restore?: "fence" | "target",
) {
  const { workload } = request;
  const demands = startDemands(
    resize ? { ...request, hardware: resize } : request,
    evidence,
  );
  // New requests can wait for the first worker. No node or allocation can
  // match an empty demand list. Keep checking account limits before queuing.
  if (
    !demands.length &&
    (!emptyFleet(evidence) ||
      request.nodeId ||
      resize ||
      restore ||
      workload === "maintenance")
  )
    return "size" as const;

  // A committed assignment is never transferred, even if another host
  // can run the same size. Lock in stable order across management replicas.
  let pinned = request.nodeId ?? request.release?.resume?.nodeId;
  if (request.release?.resume && pinned !== request.release.resume.nodeId)
    return "host" as const;
  if (workload === "database" || workload === "maintenance") {
    // Match the writer used by the detach check. A failed restore still
    // owns its original device and the incomplete target on this host.
    const [writer] = await tx
      .select({
        nodeId: starts.nodeId,
        issuedNodeId: sql<string | null>`${starts.execution}->>'issuedNodeId'`,
        ownerId: starts.ownerId,
        projectId: starts.projectId,
        environmentId: starts.environmentId,
      })
      .from(starts)
      .where(
        and(
          eq(starts.serviceId, request.serviceId),
          eq(starts.workload, "database"),
          isNotNull(starts.execution),
        ),
      )
      .orderBy(desc(sql`(${starts.execution}->>'generation')::bigint`))
      .limit(1);
    if (writer) {
      if (
        !writer.nodeId ||
        (writer.issuedNodeId && writer.issuedNodeId !== writer.nodeId) ||
        writer.ownerId !== request.ownerId ||
        writer.projectId !== request.projectId ||
        writer.environmentId !== request.environmentId ||
        (pinned && pinned !== writer.nodeId)
      )
        return "host" as const;
      pinned = writer.nodeId;
    }
  }
  const candidates = await tx
    .select()
    .from(nodes)
    .where(
      and(
        inArray(
          nodes.hostId,
          demands.map((demand) => demand.hostId),
        ),
        pinned ? eq(nodes.id, pinned) : undefined,
        isNull(nodes.revokedAt),
        isNull(nodes.drainingAt),
        isNotNull(nodes.enrolledAt),
      ),
    )
    .orderBy(nodes.id)
    .for("update");
  const [clock] = await tx
    .select({ month: utcMonth })
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, request.ownerId),
        eq(starts.requestId, request.requestId),
      ),
    );
  if (!clock) throw new DefinitionUnavailable();
  // Recheck aggregate headroom against the locked current plan. Keep the
  // original physical allocation (including cache and image bytes) pinned.
  const accountPlan = request.execution
    ? (await lockAccountPlan(tx, request.ownerId)).plan
    : request.plan;
  const terms = planTerms(accountPlan);
  const grant = await lockGrant(
    tx,
    request.ownerId,
    clock.month,
    terms.monthlyCuHours,
  );
  if (workload !== "maintenance" && grant.remaining === 0)
    return "allowance" as const;
  const heldByOwner = await ownerReservations(
    tx,
    request.ownerId,
    request.requestId,
  );
  const largest =
    resize && resize.milliCu > request.hardware.milliCu
      ? { ...request, hardware: resize }
      : request;
  if (!accountFits(heldByOwner, { ...largest, plan: accountPlan }))
    return "account" as const;
  // Only new disks require additional usable capacity. A downgrade must
  // not prevent renewing a sibling's lease or remounting its retained data.
  const newAllocation =
    !request.execution &&
    !request.release?.resume &&
    (workload === "frontend" ||
      workload === "backend" ||
      workload === "database");
  if (restore || newAllocation) {
    const total = await persistentBytes(tx, request.ownerId, {
      requestId: request.requestId,
    });
    const requested =
      total + BigInt(restore ? request.hardware.storageBytes : 0);
    if (requested > BigInt(terms.maxPersistentDataBytes)) {
      if (restore || workload !== "database") return "storage" as const;
      const [disk] = await tx
        .select({ id: starts.requestId })
        .from(starts)
        .where(
          and(
            eq(starts.ownerId, request.ownerId),
            eq(starts.projectId, request.projectId),
            eq(starts.environmentId, request.environmentId),
            eq(starts.serviceId, request.serviceId),
            eq(starts.workload, "database"),
            eq(starts.state, "released"),
            sql`(${starts.hardware}->>'storageBytes')::bigint=${request.hardware.storageBytes}`,
            sql`${starts.execution}->>'retainedVolumeId'=${starts.execution}->>'volumeId'`,
            sql`${starts.execution}->>'postgresDataRemoved' is distinct from 'true'`,
          ),
        )
        .limit(1);
      if (!disk) return "storage" as const;
    }
  }
  let placement;
  for (const node of candidates) {
    const demand = demands.find(
      (item) =>
        item.hostId === node.hostId && item.bundleDigest === node.bundleDigest,
    );
    if (!demand || (request.release && !demand.storageVerified)) continue;
    // Newer probes may renew an existing placement. Older probes cannot
    // authorize work reserved against a more recent view of this host.
    if (request.nodeRevision !== null && node.revision < request.nodeRevision)
      continue;
    const allocation = await fitOnNode(
      tx,
      request,
      node,
      demand,
      resize,
      restore,
    );
    if (!allocation) continue;
    placement = { node, demand, allocation };
    break;
  }
  if (!placement && (pinned || resize || restore || workload === "maintenance"))
    return "host" as const;

  let remaining = 0;
  if (workload !== "maintenance") {
    const reserved = await reservedCompute(
      tx,
      request.ownerId,
      heldByOwner,
      clock.month,
    );
    remaining = grant.remaining - reserved;
  }

  // A node or inventory check may finish after the last eligible instant.
  // Recheck the UTC cutoff in the statement granting authority.
  const periodGuard = and(
    eq(utcMonth, clock.month),
    grant.renewalState === "provisional" ? withinGrace(clock.month) : undefined,
  );
  if (!placement) {
    const shortfall = demands.filter(
      (item) => !request.release || item.storageVerified,
    );
    return { shortfall, remaining, periodGuard };
  }
  const { node, demand, allocation } = placement;
  return {
    node,
    allocation,
    month: clock.month,
    periodGuard,
    requiredAllocation: demand.allocation,
    storageVerified: demand.storageVerified,
    remaining,
  };
}

async function fitOnNode(
  tx: Transaction,
  request: Start,
  node: typeof nodes.$inferSelect,
  demand: ReturnType<typeof startDemands>[number],
  resize?: ServiceHardware,
  restore?: "fence" | "target",
) {
  const allocation =
    resize && request.allocation
      ? resizeAllocation(request.allocation, demand.allocation)
      : demand.allocation;

  if (restore === "fence" && request.allocation) {
    // Compute never overlaps. Both complete disks must fit until the old
    // attachment is fenced, including each disk's protected reserve.
    allocation.dataBytes += request.allocation.dataBytes;
    allocation.filesystemBytes += request.allocation.filesystemBytes;
    allocation.protectedBytes += request.allocation.protectedBytes;
  }

  const verified = Effect.runSync(inspectNode(node));
  if (!verified.evidence) return;

  const available = capacity(verified.evidence, demand.platform);
  if (!available) return;

  // Read in a new statement after the node lock. A competing owner's
  // transaction might have committed while this request was waiting.
  const heldOnNode = await tx
    .select({
      allocation: sql<
        Start["allocation"]
      >`case when ${starts.execution}->'resizeHold' is not null
        then ${starts.execution}->'resizeHold'->'allocation'
        else ${starts.allocation} end`,
      plan: starts.plan,
      workload: starts.workload,
    })
    .from(starts)
    .where(
      and(
        // A partial restore may disagree with the original grant. Keep
        // both hosts occupied until the assignment is reconciled.
        or(
          eq(starts.nodeId, node.id),
          sql`${starts.execution}->>'issuedNodeId' = ${node.id}`,
        ),
        sql`(${starts.ownerId},${starts.requestId}) <> (${request.ownerId},${request.requestId}::uuid)`,
        inArray(starts.state, ["reserved", "recovery"]),
      ),
    );
  const inventory = await tx
    .select()
    .from(NodeOccupancy)
    .where(eq(NodeOccupancy.nodeId, node.id));
  // Retirement can leave retained disks from either replacement slot.
  // Keep each disk and its filesystem overhead once, including after retry.
  const volumeId = sql<string>`${starts.execution}->>'retainedVolumeId'`;
  // A reservation without an issued execution will reopen only its latest
  // verified disk. All other volumes on this service remain occupied.
  const currentDisk = sql`(select prior.execution->>'volumeId' from "ResourceStarts" prior
    where prior."serviceId"=${starts.serviceId} and prior.workload='database'
      and prior.execution is not null
      and (prior.execution->'postgresOrigin' is null or prior.execution->>'postgresRestored'='true')
    order by (prior.execution->>'generation')::bigint desc limit 1)`;
  const retained = await tx
    .selectDistinctOn([volumeId], {
      id: volumeId,
      current: sql<boolean>`${volumeId}=${currentDisk}`,
      serviceId: starts.serviceId,
      allocation: starts.allocation,
      plan: starts.plan,
      workload: starts.workload,
    })
    .from(starts)
    .where(
      and(
        eq(starts.nodeId, node.id),
        eq(starts.state, "released"),
        sql`${starts.execution}->>'postgresDataRemoved' is distinct from 'true'`,
        sql`${volumeId} is not null`,
        sql`not exists (select 1 from "ResourceStarts" active
      where active."nodeId"=${node.id} and active.state in ('reserved','recovery')
        and (active.release->'resume'->>'volumeId'=${volumeId}
          or (active.workload='database' and active."serviceId"=${starts.serviceId}
            and coalesce(active.execution->>'volumeId',${currentDisk})=${volumeId}
            and (active."requestId"<>${request.requestId}::uuid or active."ownerId"<>${request.ownerId}))))`,
      ),
    );
  for (const volume of retained) {
    if (volume.id === request.release?.resume?.volumeId) continue;
    if (
      request.workload === "database" &&
      volume.workload === "database" &&
      volume.serviceId === request.serviceId &&
      restore !== "target" &&
      (request.execution
        ? request.execution.volumeId === volume.id
        : volume.current)
    )
      continue;
    if (!volume.allocation) return;
    heldOnNode.push({
      plan: volume.plan,
      workload: volume.workload,
      allocation: {
        ...volume.allocation,
        cpuMillicores: 0,
        memoryBytes: 0,
        imageBytes: 0,
        cacheBytes: 0,
        scratchBytes: 0,
      },
    });
  }
  if (!nodeFits(available, request, allocation, heldOnNode, inventory)) return;

  // Use a fresh statement after waiting for all locks. The granting
  // statement also checks the deadline in case it expires during admission.
  const [current] = await tx
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(eq(nodes.id, node.id), fresh));
  if (current) return allocation;
}

// Recompute the same shortfall as the allocator, under the same locks.
// A plan can outlive an account limit, placement or hardware approval.
export async function lockMachineDemand(
  tx: Transaction,
  operation: typeof ProvisioningOperations.$inferSelect,
  evidence: unknown,
) {
  const { ownerId, requestId } = operation;
  const key = and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId));
  const [target] = await tx.select().from(starts).where(key);
  if (!target) throw new DefinitionUnavailable();
  const project = await lockProject(tx, ownerId, target.projectId);
  const { plan, terms } = await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, target.serviceId),
        eq(ProjectServices.projectId, project.id),
        eq(ProjectServices.createdBy, ownerId),
        isNull(ProjectServices.retirement),
      ),
    )
    .for("update");
  const [request] = await tx
    .select()
    .from(starts)
    .where(
      and(
        key,
        eq(starts.projectId, project.id),
        eq(starts.serviceId, target.serviceId),
        eq(starts.environmentId, project.environmentId),
        eq(starts.state, "waiting"),
        eq(starts.reason, "host"),
        sql`${starts.deadline} > clock_timestamp()`,
      ),
    )
    .for("update");
  if (!service || !request) throw new DefinitionUnavailable();

  const hook = request.workload === "customer-hook-attempt";
  const eligible =
    request.workload === "build"
      ? platformHardware(terms, service.kind, "build", evidence)
      : hardwareChoices(terms, service.kind, evidence, hook).find(
          (choice) =>
            workload(service.kind, hook) === request.workload &&
            isDeepStrictEqual(choice, selectedHardware(service, request, hook)),
        );
  if (!isDeepStrictEqual(eligible, request.hardware))
    throw new DefinitionUnavailable();
  const result = await checkCapacity(tx, { ...request, plan }, evidence);
  if (
    typeof result === "string" ||
    !result.shortfall ||
    request.hardware.milliCu * initialWindowMs(request) > result.remaining ||
    !result.shortfall.some(
      (pin) =>
        pin.hostId === operation.hostId &&
        pin.bundleDigest === operation.bundleDigest,
    )
  )
    throw new DefinitionUnavailable();

  return sql`exists (
    select 1 from ${starts}
    where ${key} and ${starts.deadline} > clock_timestamp() and ${result.periodGuard}
  )`;
}

export async function reserve(
  tx: Transaction,
  request: Start,
  evidence: unknown,
  options?: { restore?: "target"; taskTimeoutMs?: number },
) {
  const result = await checkCapacity(
    tx,
    request,
    evidence,
    undefined,
    options?.restore,
  );
  if (typeof result === "string") {
    const state =
      result === "account" || result === "host" || result === "storage"
        ? "waiting"
        : "rejected";
    return outcome(tx, request, state, result);
  }
  const required =
    request.hardware.milliCu * initialWindowMs(request, options?.taskTimeoutMs);
  if (required > result.remaining) {
    return outcome(tx, request, "waiting", "allowance");
  }
  if (request.reason !== "host" || result.shortfall)
    request = await outcome(tx, request, "waiting", "host");
  if (result.shortfall) {
    // A task attempt either acquires hardware in this transaction or rolls
    // back. Its existing queued run and deadline remain authoritative.
    const capacityPlanned =
      result.shortfall.length > 0 &&
      options?.taskTimeoutMs === undefined &&
      (await planMachine(tx, request, result.shortfall, result.periodGuard));
    return { ...request, capacityPlanned };
  }
  const { node, allocation } = result;
  const [held] = await tx
    .update(starts)
    .set({
      state: "reserved",
      plan: request.plan,
      reason: null,
      nodeId: node.id,
      nodeRevision: node.revision,
      allocation,
    })
    .where(
      and(
        eq(starts.ownerId, request.ownerId),
        eq(starts.requestId, request.requestId),
        eq(starts.state, "waiting"),
        sql`${starts.deadline} > clock_timestamp()`,
        result.periodGuard,
        sql`exists (select 1 from ${nodes} where ${nodes.id} = ${node.id} and ${fresh})`,
      ),
    )
    .returning();
  return held ?? request;
}

type PlatformWork = "maintenance" | "build";
const changeStart = Effect.fn("changeStart")(function* (
  ownerId: string,
  input: typeof StartRequest.Type | typeof CancelRequest.Type,
  action: "request" | "cancel" | "retry",
  platform?: PlatformWork,
) {
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
        const project = await lockProject(tx, ownerId, input.projectId);
        const { plan, terms } = await lockAccountPlan(tx, ownerId);
        const [service] = await tx
          .select()
          .from(ProjectServices)
          .where(
            and(
              eq(ProjectServices.id, input.serviceId),
              eq(ProjectServices.projectId, project.id),
              eq(ProjectServices.createdBy, ownerId),
              isNull(ProjectServices.retirement),
            ),
          )
          .for("update");
        if (!service || (input.hook && service.kind !== "job"))
          throw new ProjectUnavailable();

        const target = platform ?? workload(service.kind, input.hook);
        await tx
          .update(starts)
          .set({ state: "expired", reason: null })
          .where(
            and(
              eq(starts.ownerId, ownerId),
              eq(starts.serviceId, service.id),
              expiredWait,
            ),
          );
        const key = and(
          eq(starts.ownerId, ownerId),
          eq(starts.requestId, input.requestId),
        );
        const [current] = await tx
          .select({ start: starts, ...ownerStatus })
          .from(starts)
          .where(key)
          .for("update");
        const existing = current?.start;
        if (existing?.release && action !== "retry")
          throw new ProjectUnavailable();
        if (
          existing &&
          (existing.projectId !== project.id ||
            existing.environmentId !== project.environmentId ||
            existing.serviceId !== service.id ||
            existing.workload !== target)
        )
          throw new ProjectUnavailable();
        if (action === "cancel") {
          if (!existing) throw new ProjectUnavailable();
          if (existing.state !== "reserved" && existing.state !== "waiting")
            return status(existing, { ...current, saved: service.hardware });
          const [released] = await tx
            .update(starts)
            .set({ state: "released", reason: null })
            .where(key)
            .returning();
          if (!released) throw new DefinitionUnavailable();
          return status(released);
        }
        if (existing) {
          if (
            "profileId" in input &&
            (existing.hardware.profileId !== input.profileId ||
              existing.hardware.catalogVersion !== input.catalogVersion ||
              existing.hardware.storageBytes !== input.storageBytes)
          )
            throw new SizeUnavailable();
          if (action !== "retry" || existing.state !== "waiting")
            return status(existing, { ...current, saved: service.hardware });
        }
        if (action === "retry" && !existing) throw new ProjectUnavailable();

        const saved = selectedHardware(service, existing, input.hook);
        const hardware = platform
          ? platformHardware(terms, service.kind, platform, evidence)
          : hardwareChoices(terms, service.kind, evidence, input.hook).find(
              (item) =>
                "profileId" in input &&
                isDeepStrictEqual(item, saved) &&
                item.catalogVersion === input.catalogVersion &&
                item.profileId === input.profileId &&
                item.storageBytes === input.storageBytes,
            );
        if (existing && !isDeepStrictEqual(hardware, existing.hardware)) {
          return status(await outcome(tx, existing, "rejected", "size"));
        }
        if (!hardware) throw new SizeUnavailable();
        if (existing) {
          return status(await reserve(tx, { ...existing, plan }, evidence));
        }

        await requireIdle(tx, service.id, target);
        const [request] = await tx
          .insert(starts)
          .values({
            ownerId,
            requestId: input.requestId,
            projectId: project.id,
            environmentId: project.environmentId,
            serviceId: service.id,
            workload: target,
            hardware,
            plan,
            state: "waiting",
            reason: "host",
            deadline: sql`clock_timestamp() + ${catalog.executionDefaults.pendingCapacityDeadlineSeconds} * interval '1 second'`,
          })
          .returning();
        if (!request) throw new DefinitionUnavailable();
        return status(await reserve(tx, request, evidence));
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ||
      cause instanceof SizeUnavailable ||
      cause instanceof StartInProgress
        ? cause
        : new DefinitionUnavailable(),
  });
});

export function requestStart(ownerId: string, input: typeof StartRequest.Type) {
  return changeStart(ownerId, input, "request");
}

export function cancelStart(ownerId: string, input: typeof CancelRequest.Type) {
  return changeStart(ownerId, input, "cancel");
}

// Only trusted coordinators may select a platform operation. Customer input
// cannot select this path or remove its reservations.
export function reservePlatformWork(
  ownerId: string,
  input: typeof CancelRequest.Type,
  kind: PlatformWork,
) {
  return changeStart(ownerId, input, "request", kind);
}

export function releasePlatformWork(
  ownerId: string,
  input: typeof CancelRequest.Type,
  kind: PlatformWork,
) {
  return changeStart(ownerId, input, "cancel", kind);
}

export const retryWaitingStarts = Effect.fn("retryWaitingStarts")(function* () {
  // A cancellation or retirement can hold a row across the deadline. Leave
  // it for the next pass without delaying unrelated owners' reservations.
  yield* Effect.tryPromise({
    try: () =>
      database.update(starts).set({ state: "expired", reason: null })
        .where(sql`(${starts.ownerId}, ${starts.requestId}) in (
          select ${starts.ownerId}, ${starts.requestId}
          from ${starts}
          where ${expiredWait}
          for update skip locked
        )`),
    catch: () => new DefinitionUnavailable(),
  });
  const waiting = yield* Effect.tryPromise({
    try: () =>
      database
        .select()
        .from(starts)
        .where(
          and(
            eq(starts.state, "waiting"),
            sql`${starts.deadline} > clock_timestamp()`,
          ),
        )
        .orderBy(starts.deadline),
    catch: () => new DefinitionUnavailable(),
  });
  for (const item of waiting) {
    const { projectId, serviceId, requestId, hardware } = item;
    const { catalogVersion, profileId, storageBytes } = hardware;
    // A retired or unavailable project must not delay other owners.
    const platform =
      item.workload === "build" || item.workload === "maintenance"
        ? item.workload
        : undefined;
    yield* changeStart(
      item.ownerId,
      {
        projectId,
        serviceId,
        requestId,
        catalogVersion,
        profileId,
        storageBytes,
        hook: item.workload === "customer-hook-attempt",
      },
      "retry",
      platform,
    ).pipe(Effect.ignore);
  }
});
