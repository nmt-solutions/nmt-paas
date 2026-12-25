import "server-only";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  sql,
} from "@repo/database/drizzle-orm";
import {
  MonthlyComputeGrants as grants,
  Projects,
  ProjectServices,
  ResourceStarts as starts,
  SecurityAudit,
  ServiceOperations as operations,
  WorkloadNodes as nodes,
  type Execution,
  type PostgresOrigin,
  type RetirementTarget,
  type ServiceHardware,
} from "@repo/database/schema";
import {
  authenticatedExecutionReport,
  buildGrant,
  isTaskWorkload,
  requestExecutionProof,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { effectivePlan, lockAccountPlan, recordUsage } from "./account";
import {
  executionIdentity,
  matchesAssignment,
  releasePayload,
} from "./execution-identity";
import { closeExpiredGrace } from "./renewal-grace";
import {
  budget,
  initialWindowMs,
  issueMonth,
  leaseMs,
} from "./compute-reservations";
import { admitQueuedPushes } from "./automatic-releases";
import {
  hardwareChoices,
  planAllowsSize,
  platformHardware,
  postgresSizes,
} from "./hardware-profiles";
import { SecretRoot } from "./scoped-secrets";
import { SecretCustody, SecretError } from "./secret-custody";
import {
  requireCredentials,
  checkingBackup,
  detachedSource,
  selectedBackup,
  restoreSource,
} from "./postgres-restore";
import { fresh } from "./node-enrollment";
import {
  admittedEngine,
  confirmedIdleStop,
  PostgresAdmission,
  postgresUpgrade,
  type PostgresReview,
} from "./postgres-admission";
import { initialEngine } from "./postgres-provision";
import { claimUpgradeBackup, sourceOf } from "./postgres-backups";
import {
  eligibleRange,
  resolvePostgresSize,
  type ResizeSelection,
  type SizeChoice,
} from "./postgres-sizing";
import { catalog, planTerms, postgresIdlePolicy } from "./platform-catalog";
import { coversIssuedPlan } from "./plan-terms";
import {
  observeProduction,
  overlapMs,
  readinessMs,
  recordProductionNotice,
  rollback,
} from "./production";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectUnavailable,
} from "./project-definitions";
import {
  assessCapacity,
  CancelRequest,
  computeExhausted,
  confirmationDeadline,
  reserve,
  utcMonth,
} from "./resource-starts";
import {
  requireIdle,
  RuntimeEvidence,
  selectedHardware,
  SizeUnavailable,
  StartInProgress,
  workload,
} from "./service-hardware";
import {
  ResizeUnavailable,
  ServiceCommand,
  serviceState,
} from "./service-lifecycle";
import settings from "../config/releases.json";
import {
  canContinueTask,
  finishTask,
  interruptTask,
  prepareTask,
  tasksEnabled,
} from "./task-attempt";
import {
  readyDependencies,
  queueImage,
  productionApps,
  releaseAccess,
  releaseAction,
  releasesEnabled,
  reserveRelease,
  runtimeChoice,
  ReviewChanged,
  stageSource,
  validateRelease,
  verifiedAppImage,
} from "./source-releases";

export const ExecutionRequest = Schema.Struct({
  ...CancelRequest.fields,
  action: Schema.Literals(["start", "inspect", "stop"]),
});
type Input = typeof ExecutionRequest.Type;
type Operation = Omit<Input, "action"> & {
  task?: { timeoutMs: number; deadline: number };
  action: ExecutionCommand["action"];
  intent?: ReturnType<typeof releaseAction>;
  expectedSequence?: number;
  expectedExecutionId?: string;
  quotaStop?: boolean;
  planStop?: boolean;
  releaseId?: string;
  recovery?: Recovery & { operatorId: string };
  retirement?: boolean;
  postgresResize?: ResizeSelection;
  replacing?: string;
  restore?: {
    capture?: boolean;
    grant: string;
    submissionId: string;
    systemId: string;
  };
  origin?: PostgresOrigin;
  wake?: {
    requestId: string;
    executionId: string;
    authorize: (
      tx: Transaction,
      successor: ExecutionCommand & { postgresCredentialVolume?: string },
    ) => Promise<void>;
  };
  idle?: {
    grant: string;
    version: number;
    confirm: (seconds: number) => Promise<boolean>;
  };
  serviceCommand?: typeof ServiceCommand.Type;
};
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;
const limits = catalog.executionDefaults;
const heartbeatMs = limits.heartbeatSeconds * 1000;
// Collect a short task's output before its absolute cutoff. This never
// extends the heartbeat freshness or the lease renewal window.
const finalTaskPollMs = 2000;
const renewalMs = limits.leaseRenewalSeconds * 1000;
const confirmationMs = limits.hardKillConfirmationTimeoutSeconds * 1000;
const taskGraceMs = limits.taskCancellationGraceSeconds * 1000;

const nowMs =
  sql<number>`floor(extract(epoch from clock_timestamp())*1000)::bigint`.mapWith(
    Number,
  );

export const RecoverySelection = Schema.Struct({
  executionId: Schema.String.check(Schema.isUUID()),
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  sequence: Schema.Int.check(Schema.isGreaterThan(0)),
});
type Recovery = typeof RecoverySelection.Type;

function incidentReason(run: Execution, now: number) {
  if (run.pending && now < confirmationDeadline(run)) return null;
  if (run.stopRequested) return "Stop unconfirmed";
  if (run.guestChanged) return "Guest identity changed";
  if (now >= Math.min(run.expiresAt, run.leaseExpiresAt))
    return "Time limit reached";
  if (!run.heartbeatAt) return "Start unconfirmed";
  if (run.state === "unknown" || now >= run.heartbeatAt + renewalMs)
    return "Heartbeat lost";
  return null;
}

function operatorHolds(operatorId: string) {
  return database
    .select({
      request: starts,
      name: nodes.name,
      revoked: nodes.revokedAt,
      invalidRevision: sql<boolean>`${nodes.enrolledAt} is null or ${starts.nodeRevision} is null
        or ${nodes.revision} < ${starts.nodeRevision}`,
      now: nowMs,
    })
    .from(starts)
    .innerJoin(
      nodes,
      // Only the issuing operator can see the guest. A stale reservation
      // must not disclose its identity to a different host's operator.
      and(
        sql`${nodes.id}::text = coalesce(${starts.execution}->>'issuedNodeId', ${starts.nodeId}::text)`,
        eq(nodes.ownerId, operatorId),
      ),
    );
}

export const executionIncidents = Effect.fn("executionIncidents")(function* (
  operatorId: string,
) {
  const rows = yield* Effect.tryPromise({
    try: () => {
      const open = operatorHolds(operatorId).where(
        and(eq(starts.state, "recovery"), isNotNull(starts.execution)),
      );
      const latest = operatorHolds(operatorId)
        .where(
          and(
            eq(starts.state, "released"),
            sql`${starts.execution}->>'recoveryOperator' = ${operatorId}`,
            sql`${starts.execution}->>'confirmedAt' is not null`,
          ),
        )
        .orderBy(desc(sql`(${starts.execution}->>'confirmedAt')::bigint`))
        .limit(1);
      return open.unionAll(latest);
    },
    catch: () => new DefinitionUnavailable(),
  });
  const incidents = [];
  for (const { request, name, revoked, invalidRevision, now } of rows) {
    const run = request.execution!;
    const assignmentChanged =
      invalidRevision || !matchesAssignment(request, run);
    const confirmedAt =
      request.state === "released" ? run.confirmedAt : undefined;
    const reason = confirmedAt
      ? "Stop confirmed"
      : revoked
        ? "Node revoked"
        : assignmentChanged
          ? "Assignment changed"
          : incidentReason(run, now);
    if (!reason) continue;
    incidents.push({
      node: name,
      executionId: run.executionId,
      generation: run.generation,
      sequence: run.sequence,
      heartbeatAt: run.heartbeatAt,
      expiresAt: run.expiresAt,
      reason,
      confirmedAt,
      recoverable:
        !confirmedAt && !revoked && !assignmentChanged && !!run.generation,
    });
  }
  return incidents;
});

export function executionCommand(
  request: Start,
  execution: Execution,
  node: typeof nodes.$inferSelect,
  action: ExecutionCommand["action"],
): ExecutionCommand {
  const { hardware, allocation, nodeId, ownerId, workload } = request;
  if (!allocation || !nodeId || workload === "maintenance")
    throw new ProjectUnavailable();
  const terms = planTerms(request.plan);
  const { operationId } = execution;
  return {
    operationId,
    action,
    ownerId,
    projectId: request.projectId,
    serviceId: request.serviceId,
    environmentId: request.environmentId,
    requestId: request.requestId,
    workload,
    nodeId,
    operatorId: node.ownerId,
    hostId: node.hostId,
    bundleDigest: node.bundleDigest,
    executionId: execution.executionId,
    volumeId: execution.volumeId,
    generation: execution.generation,
    sequence: execution.sequence,
    leaseIssuedAt: execution.leaseIssuedAt,
    leaseExpiresAt: execution.leaseExpiresAt,
    issuedAt: execution.issuedAt,
    expiresAt: execution.expiresAt,
    ...(action === "stop" &&
      execution.taskGraceUntil !== undefined && {
        taskGraceUntil: execution.taskGraceUntil,
      }),
    cpuMillicores: hardware.cpuMillicores,
    memoryBytes: hardware.memoryBytes,
    storageBytes: hardware.storageBytes,
    hostCpuMillicores: allocation.cpuMillicores,
    hostMemoryBytes: allocation.memoryBytes,
    filesystemBytes: allocation.filesystemBytes,
    maxPids: terms.maxPids,
    maxOpenFiles: terms.maxOpenFiles,
    logRate: terms.maxLogBytesPerSecondPerExecution,
    logBytes: terms.maxLogBytesPerExecution,
    ...(execution.postgres && { postgres: execution.postgres }),
    ...(request.release ? { release: releasePayload(request.release) } : {}),
  };
}

export function confirmedPostgresDetach(
  row: Start,
  node: typeof nodes.$inferSelect,
) {
  const run = row.execution;
  return (
    !!run?.postgres &&
    !!run.postgresGrant &&
    !run.resizeHold &&
    confirmedDetach(row, node)
  );
}

function confirmedDetach(row: Start, node: typeof nodes.$inferSelect) {
  return (
    row.state === "released" &&
    row.nodeId === node.id &&
    !!node.enrolledAt &&
    !node.revokedAt &&
    !!row.execution?.volumeId &&
    row.execution.retainedVolumeId === row.execution.volumeId &&
    confirmedExecutionStop(row, node)
  );
}

async function authorize(
  tx: Transaction,
  ownerId: string,
  input: Operation,
  build: boolean,
  confirming = false,
) {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const project = await lockProject(tx, ownerId, input.projectId);
  const account = await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, input.serviceId),
        eq(ProjectServices.projectId, project.id),
        eq(ProjectServices.createdBy, ownerId),
      ),
    )
    .for("update");
  if (!service || (input.hook && (build || service.kind !== "job")))
    throw new ProjectUnavailable();
  const key = and(
    eq(starts.ownerId, ownerId),
    eq(starts.requestId, input.requestId),
    eq(starts.serviceId, service.id),
    eq(starts.projectId, project.id),
    eq(starts.environmentId, project.environmentId),
    eq(starts.workload, build ? "build" : workload(service.kind, input.hook)),
  );
  const [request] = await tx.select().from(starts).where(key).for("update");
  if (!request) throw new ProjectUnavailable();
  if (isTaskWorkload(request.workload)) {
    if (
      request.release &&
      !input.task &&
      !input.recovery &&
      !input.retirement &&
      input.expectedSequence === undefined
    )
      throw new ProjectUnavailable();

    // Check before dispatch and again on receipt. A partial restore must
    // never turn a metered job into an unmetered hardware check.
    const run = request.execution;
    if (
      run &&
      (Boolean(run.taskGrant) !== Boolean(request.release) ||
        run.issuedIdentity !== executionIdentity(request, run))
    )
      throw new ProjectUnavailable();
  }
  const retirement = service.retirement;
  if (retirement) {
    // Preserve an already claimed stop, including a resize or restart.
    // New claims are restricted to cleanup of the original issued targets.
    const cleanup =
      confirming ||
      input.retirement ||
      input.recovery ||
      input.expectedSequence !== undefined;
    const target = retirement.pending.find(
      (item) => "requestId" in item && item.requestId === request.requestId,
    );
    if (
      !cleanup ||
      input.action !== "stop" ||
      retirement.environmentId !== project.environmentId ||
      !target ||
      !("identity" in target) ||
      !target.identity ||
      !request.execution ||
      target.identity !== executionIdentity(request, request.execution)
    )
      throw new ProjectUnavailable();
  } else if (input.retirement) {
    throw new ProjectUnavailable();
  }
  if (!confirming && input.intent && request.release) {
    if (releaseAction(request) !== input.intent) throw new ProjectUnavailable();
    if (
      input.intent === "service" &&
      input.action === "stop" &&
      (request.release.resume || request.execution?.production === "serving") &&
      !request.execution?.stopRequested
    )
      throw new ProjectUnavailable();
    if (
      input.intent === "service" &&
      (await productionApps(tx, service, request.environmentId)).length > 1
    )
      throw new ProjectUnavailable();
    if (request.execution?.production === "standby")
      throw new ProjectUnavailable();
  }
  if (
    request.release &&
    !input.recovery &&
    input.expectedSequence === undefined &&
    input.releaseId !== request.release.id
  )
    throw new ProjectUnavailable();
  return { account, service, key, request };
}

async function verifiedCapacity(
  tx: Transaction,
  request: Start,
  evidence: unknown,
  restore?: "target",
) {
  const capacity = await assessCapacity(
    tx,
    request,
    evidence,
    undefined,
    restore,
  );
  if (
    typeof capacity === "string" ||
    (request.execution &&
      issueMonth(request.execution.issuedAt) !== capacity.month) ||
    !capacity.storageVerified ||
    capacity.node.id !== request.nodeId ||
    !isDeepStrictEqual(capacity.allocation, request.allocation)
  ) {
    throw new SizeUnavailable();
  }
  const guard = and(
    capacity.periodGuard,
    sql`exists(select 1 from ${nodes} where ${nodes.id}=${capacity.node.id} and ${fresh})`,
  );
  return { guard, remaining: capacity.remaining };
}

export async function verifyBudget(
  tx: Transaction,
  request: Start,
  evidence: unknown,
  required = budget(request),
  restore?: "target",
) {
  const capacity = await verifiedCapacity(tx, request, evidence, restore);
  if (required > capacity.remaining) throw new SizeUnavailable();
  return capacity.guard;
}

async function reserveResize(
  tx: Transaction,
  request: Start,
  hardware: ServiceHardware,
  evidence: unknown,
  restore?: "fence",
) {
  const capacity = await assessCapacity(
    tx,
    request,
    evidence,
    hardware,
    restore,
  );
  if (capacity === "size") throw new SizeUnavailable();
  if (typeof capacity === "string")
    throw new ResizeUnavailable({ reason: capacity });
  if (!capacity.storageVerified || capacity.node.id !== request.nodeId) {
    throw new ResizeUnavailable({ reason: "host" });
  }
  if (request.workload === "database") {
    // The retained device cannot grow to satisfy a different overhead
    // measurement or surrender space reserved for recovery.
    const quota = request.execution?.postgresQuota;
    const next = capacity.requiredAllocation;
    if (
      !quota ||
      next.protectedBytes !== request.allocation?.protectedBytes ||
      quota.volumeBytes - quota.projectBytes < next.protectedBytes ||
      quota.volumeBytes >
        hardware.storageBytes +
          next.protectedBytes +
          Math.floor(next.filesystemBytes / 2)
    )
      throw new SizeUnavailable();
  }
  const held = budget(request);
  const duration = request.workload === "database" ? leaseMs : overlapMs;
  if (held + hardware.milliCu * duration > capacity.remaining) {
    throw new ResizeUnavailable({ reason: "allowance" });
  }
  return {
    hold: { milliCu: hardware.milliCu, allocation: capacity.allocation },
    guard: and(
      capacity.periodGuard,
      sql`exists(select 1 from ${nodes} where ${nodes.id}=${capacity.node.id} and ${fresh})`,
    ),
  };
}

async function resumeService(
  tx: Transaction,
  request: Start,
  service: typeof ProjectServices.$inferSelect,
  operationId: string,
  evidence: unknown,
  action: "start" | "restart" | "resize",
  resizeHardware?: ServiceHardware,
) {
  const { execution, release, nodeId, workload } = request;
  const hardware = resizeHardware ?? request.hardware;
  const terms = planTerms(request.plan);
  const receipt = release?.provenance?.receipt;
  if (
    !release ||
    !receipt ||
    receipt.bytes > terms.maxOciArchiveBytes ||
    receipt.unpacked > terms.maxUnpackedImageBytes ||
    !execution?.cleanupReceipt ||
    !execution.confirmedAt ||
    !nodeId ||
    execution.retainedVolumeId !== execution.volumeId ||
    request.state !== "released" ||
    execution.production !== "serving" ||
    hardware.storageBytes !== request.hardware.storageBytes ||
    !isDeepStrictEqual(
      action === "start" ? hardware : request.hardware,
      runtimeChoice(service, request.plan, evidence),
    )
  )
    throw new SizeUnavailable();
  return reserveRelease(
    tx,
    request,
    workload,
    hardware,
    {
      ...release,
      archiveLimit: terms.maxOciArchiveBytes,
      unpackedLimit: terms.maxUnpackedImageBytes,
      resume: {
        ...(action === "resize" && { resize: true }),
        operationId,
        requestId: request.requestId,
        generation: execution.generation,
        volumeId: execution.volumeId,
        nodeId,
      },
    },
    evidence,
  );
}

// The project, owner and service are locked. Record the owner's decision in
// the same commit as its dispatch intent, even if the browser disconnects.
async function acceptServiceCommand(
  tx: Transaction,
  command: typeof ServiceCommand.Type,
  { request, service, account }: Awaited<ReturnType<typeof authorize>>,
  evidence: unknown,
) {
  const { operationId, generation, version, action } = command;
  const { ownerId, serviceId, requestId, environmentId } = request;
  if (
    (request.execution?.generation ?? request.release?.resume?.generation) !==
      generation ||
    request.release?.id !== command.releaseId ||
    (service.kind !== "frontend" && service.kind !== "backend")
  )
    throw new ProjectUnavailable();
  const [prior] = await tx
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.ownerId, ownerId),
        eq(operations.operationId, operationId),
      ),
    );
  if (prior) {
    if (
      prior.targetRequestId !== requestId ||
      prior.generation !== generation ||
      prior.action !== action ||
      (command.action === "start" &&
        (prior.resizeHardware?.profileId !== command.startSize?.profileId ||
          prior.resizeHardware?.catalogVersion !==
            command.startSize?.catalogVersion)) ||
      (command.action === "resize" &&
        (prior.resizeHardware?.profileId !== command.profileId ||
          prior.resizeHardware.catalogVersion !== command.catalogVersion)) ||
      prior.serviceId !== serviceId ||
      prior.version !== version + 1
    )
      throw new ProjectUnavailable();
    return null;
  }
  if (action !== "stop") {
    const [balance] = await tx
      .select({ exhausted: computeExhausted })
      .from(starts)
      .where(and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId)));
    if (balance?.exhausted)
      throw new ResizeUnavailable({ reason: "allowance" });
  }
  if (
    action !== "stop" &&
    (!releasesEnabled || (action !== "start" && account.plan !== request.plan))
  ) {
    throw new SizeUnavailable();
  }
  // Reject a known-ineligible restart before stopping the serving guest.
  // Dispatch still revalidates the release after any capacity wait.
  const access =
    action === "stop" ? undefined : await releaseAccess(tx, request);
  const apps = await productionApps(tx, service, environmentId);
  const current = await serviceState(tx, service, environmentId, apps, access);
  if (
    !current ||
    current.target.requestId !== requestId ||
    current.target.version !== version ||
    (command.action === "start" &&
      (!current.canStart ||
        !isDeepStrictEqual(command.startSize, current.target.startSize))) ||
    (action === "stop" && !current.canStop) ||
    ((action === "restart" || action === "resize") && !current.canRestart)
  )
    throw new ReviewChanged();
  let resizeHardware;
  let start;
  if (action !== "stop") {
    await requireIdle(tx, service.id, "build");
    if (!(await verifiedAppImage(tx, request))) throw new ReviewChanged();
    if (command.action === "start") {
      if (command.startSize) resizeHardware = current.hardware;
      if (request.plan !== account.plan) {
        if (!request.nodeId || !(await readyDependencies(tx, request)))
          throw new SizeUnavailable();
        const [signer] = await tx
          .select()
          .from(nodes)
          .where(eq(nodes.id, request.nodeId));
        if (!signer || !confirmedDetach(request, signer))
          throw new SizeUnavailable();
      }
      start = await resumeService(
        tx,
        { ...request, plan: account.plan },
        service,
        operationId,
        evidence,
        "start",
        resizeHardware,
      );
    } else if (command.action === "resize") {
      resizeHardware = hardwareChoices(
        account.terms,
        service.kind,
        evidence,
      ).find(
        (choice) =>
          choice.catalogVersion === command.catalogVersion &&
          choice.profileId === command.profileId &&
          choice.storageBytes === request.hardware.storageBytes,
      );
      if (
        !resizeHardware ||
        !isDeepStrictEqual(
          request.hardware,
          runtimeChoice(service, request.plan, evidence),
        ) ||
        request.hardware.profileId === resizeHardware.profileId
      )
        throw new SizeUnavailable();
    } else {
      await verifyBudget(tx, request, evidence);
    }
  }

  await tx.insert(operations).values({
    ownerId,
    operationId,
    serviceId,
    version: version + 1,
    targetRequestId: requestId,
    generation,
    action,
    resizeHardware,
  });

  const commandLabels = {
    start: "Service start requested",
    stop: "Service stop requested",
    restart: "Service restart requested",
    resize: "Service resize requested",
  };
  await tx.insert(SecurityAudit).values({
    principalId: ownerId,
    projectId: request.projectId,
    environmentId,
    serviceId,
    revision: version + 1,
    category: "command",
    actor: "Owner",
    action: commandLabels[action],
  });

  // Withdraw only the successor. Leave the exact pending stop and its
  // reservation untouched so the original proof can still settle it.
  if (action === "stop" && current.cancelResize) return null;

  // The quota stop already detached this volume. Record the owner's
  // decision without sending another command to the former guest.
  if (action === "stop" && request.state === "released") return null;

  // Before dispatch there is no guest to stop. A concurrent dispatch will
  // have assigned a new generation, invalidating this exact cancellation.
  if (action === "stop" && !request.execution && request.release.resume) {
    await tx
      .update(starts)
      .set({ state: "released", reason: null })
      .where(and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId)));
    return null;
  }

  return { start, resizeHardware };
}

// A connection never queues a future start. Admission, the successor claim
// and the final peer and credential checks must all commit together.
async function reserveWake(
  tx: Transaction,
  ownerId: string,
  input: Operation,
  wake: NonNullable<Operation["wake"]>,
  evidence: unknown,
) {
  const { service, account, request } = await authorize(
    tx,
    ownerId,
    {
      ...input,
      requestId: wake.requestId,
    },
    false,
  );
  const run = request.execution;
  if (
    request.workload !== "database" ||
    request.state !== "released" ||
    run?.executionId !== wake.executionId ||
    !confirmedIdleStop(run) ||
    !isDeepStrictEqual(service.hardware, request.hardware)
  )
    throw new ProjectUnavailable();
  await requireIdle(tx, service.id, "database");
  await reserveDatabase(
    tx,
    request,
    input.requestId,
    request.hardware,
    account.plan,
    evidence,
  );
}

async function reserveDatabase(
  tx: Transaction,
  request: Start,
  requestId: string,
  hardware: ServiceHardware,
  plan: string,
  evidence: unknown,
  restore?: "target",
) {
  const [next] = await tx
    .insert(starts)
    .values({
      ownerId: request.ownerId,
      requestId,
      projectId: request.projectId,
      environmentId: request.environmentId,
      serviceId: request.serviceId,
      workload: "database",
      hardware,
      plan,
      state: "waiting",
      reason: "host",
      deadline: sql`clock_timestamp() + ${limits.pendingCapacityDeadlineSeconds} * interval '1 second'`,
    })
    .returning();
  if (
    !next ||
    (await reserve(tx, next, evidence, { restore })).state !== "reserved"
  )
    throw new SizeUnavailable();
}

async function preparePostgresResize(
  tx: Transaction,
  scope: Awaited<ReturnType<typeof authorize>>,
  selection: ResizeSelection,
  now: number,
  evidence: unknown,
  approval: PostgresReview | null,
  credentials: RestoreCredentials | undefined,
  restore?: Operation["restore"],
) {
  const { request, account, key, service } = scope;
  const { hardware, execution: run } = request;
  const storage = run?.postgresStorage;
  if (
    !run?.postgres ||
    !approval ||
    run.executionId !== selection.executionId ||
    request.environmentId !== selection.environmentId ||
    request.plan !== account.plan ||
    !admittedEngine(approval, run.postgres) ||
    run.pending ||
    run.stopRequested ||
    run.postgresStopReason ||
    run.state !== "running" ||
    run.stage !== "ready" ||
    !run.postgresReady ||
    !run.postgresQuota ||
    !run.heartbeatAt ||
    now >= run.heartbeatAt + renewalMs ||
    now >= Math.min(run.leaseExpiresAt, run.expiresAt) ||
    storage?.pressure !== "normal" ||
    now - storage.observedAt >= 5000 ||
    run.issuedIdentity !== executionIdentity(request, run) ||
    !isDeepStrictEqual(service.hardware, hardware)
  )
    throw new ProjectUnavailable();

  if (restore) {
    const selected = run.postgresRestore;
    if (
      !approval.backups ||
      !selected ||
      selected.state !==
        (selected.upgrade && !restore.capture ? "capturing" : "checking") ||
      (restore.capture && !selected.upgrade) ||
      (selected.upgrade &&
        !isDeepStrictEqual(
          selected.upgrade,
          postgresUpgrade(approval, run.postgres),
        )) ||
      selected.submissionId !== restore.submissionId ||
      run.postgresGrant !== restore.grant
    )
      throw new ProjectUnavailable();
    const source = sourceOf(
      { ...request, executionId: run.executionId },
      run.volumeId,
    );
    const backup = await selectedBackup(tx, source, account.plan, selected);
    if (restore.capture) {
      if (!backup.capture) throw new SizeUnavailable();
      await claimUpgradeBackup(
        tx,
        source,
        selected.submissionId,
        backup.capture,
      );
    }
    if (
      selected.upgrade &&
      !restore.capture &&
      (backup.point.submissionId !== selected.submissionId ||
        backup.point.executionId !== run.executionId ||
        backup.point.requestId !== request.requestId)
    )
      throw new ProjectUnavailable();
    if (!credentials) throw new SizeUnavailable();
    await requireCredentials(
      tx,
      request,
      run,
      credentials.root,
      credentials.custody,
    );
  } else if (checkingBackup(run)) {
    throw new ProjectUnavailable();
  }

  if (!request.nodeId) throw new SizeUnavailable();
  const [writer] = await tx
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, request.nodeId), isNull(nodes.revokedAt)));
  if (!writer?.enrolledAt) throw new SizeUnavailable();
  const decision = resolvePostgresSize(
    run,
    hardware,
    account.plan,
    evidence,
    selection,
    writer,
  );
  const target = decision.hardware;
  // Check even the intermediate steps. Their measured overhead can exceed
  // the maximum profile's. Reserve only the actual next allocation.
  let reservation;
  for (const candidate of decision.candidates) {
    const check = await reserveResize(
      tx,
      request,
      candidate.hardware,
      evidence,
      restore ? "fence" : undefined,
    );
    if (candidate.hardware === target) reservation = check;
  }
  if (!reservation) throw new SizeUnavailable();
  const deadline = Math.min(
    run.heartbeatAt + renewalMs,
    run.leaseExpiresAt,
    run.expiresAt,
    storage.observedAt + 5000,
  );
  const guard = and(reservation.guard, sql`${nowMs} < ${deadline}::bigint`);
  if (restore?.capture && run.postgresRestore) {
    // Check capacity before interrupting connections. Check again and hold
    // it for the successor only after the new physical copy is verified.
    const [saved] = await tx
      .update(starts)
      .set({
        execution: {
          ...run,
          postgresRestore: { ...run.postgresRestore, state: "capturing" },
        },
      })
      .where(and(key, guard))
      .returning({ id: starts.requestId });
    if (!saved) throw new SizeUnavailable();
    return null;
  }
  if (!restore && target.milliCu === hardware.milliCu) {
    const [saved] = await tx
      .update(starts)
      .set({
        execution: {
          ...run,
          postgresRange: decision.range,
          postgresSizeVersion: selection.version + 1,
          postgresLoad: undefined,
        },
      })
      .where(and(key, guard))
      .returning({ id: starts.requestId });
    if (!saved) throw new SizeUnavailable();
    return null;
  }
  return {
    guard,
    hold: reservation.hold,
    change: { hardware: target, range: decision.range },
  };
}

// Persist the stop intent with revocation even if the process dies before
// the next sweep. A committed result or checkpoint keeps its outcome.
function revokeTaskAccess(run: Execution) {
  if (!run.taskGrant) return {};
  return {
    taskVerifier: undefined,
    taskOutcome: run.taskOutcome ?? "interrupted",
  } as const;
}

// The month-end shutdown preserves intent. An earlier lease expiry, failed
// promotion, idle suspension or manual stop does not authorize a successor.
function stoppingForReset(request: Start, input: Operation, now: number) {
  const run = request.execution;
  if (
    !run ||
    input.expectedSequence === undefined ||
    input.action !== "stop" ||
    run.stopRequested ||
    run.guestChanged ||
    run.recoveryOperator ||
    run.expiresAt > run.leaseExpiresAt
  )
    return false;

  if (run.postgres)
    return (
      !run.postgresStopReason &&
      run.postgresReady &&
      now >= run.expiresAt - limits.databaseStopGraceSeconds * 1000
    );

  return (
    !!request.release?.slot &&
    run.production === "serving" &&
    now >= run.expiresAt - limits.serviceStopGraceSeconds * 1000
  );
}

function incompatibleSize(request: Start, plan: string) {
  if (plan === request.plan) return false;
  if (request.execution?.taskGrant)
    return !coversIssuedPlan(plan, request.plan);
  const terms = planTerms(plan);
  if (request.workload === "database") {
    const range = request.execution?.postgresRange;
    return (
      !planAllowsSize(terms, "database", request.hardware) ||
      (range !== undefined && range.max > terms.postgresql.maxAutoscalingCu)
    );
  }
  if (
    request.release &&
    (request.workload === "frontend" || request.workload === "backend")
  ) {
    return !planAllowsSize(terms, request.workload, request.hardware);
  }
  return false;
}

async function prepareWriter(
  tx: Transaction,
  scope: Awaited<ReturnType<typeof authorize>>,
  input: Operation,
  approval: PostgresReview | null,
  evidence: unknown,
) {
  const { request, service, account } = scope;
  const { ownerId, hardware, nodeId, allocation } = request;
  if (!nodeId || !allocation || !approval) throw new SizeUnavailable();

  let postgresRange: Execution["postgresRange"];
  let postgresIdleElapsed: number | undefined;
  let retained: string | undefined;
  let postgresCredentialVolume: string | undefined;
  let postgresRecoveryOf: string | undefined;
  let engine = initialEngine(approval);
  // A failed attempt may already have created durable data. Only a
  // signed detach for this exact writer can authorize another mount.
  const [previous] = await tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.serviceId, service.id),
        eq(starts.workload, "database"),
        isNotNull(starts.execution),
      ),
    )
    .orderBy(desc(sql`(${starts.execution}->>'generation')::bigint`))
    .limit(1);
  if (previous) {
    const run = previous.execution;
    const [signer] = await tx
      .select()
      .from(nodes)
      .where(eq(nodes.id, nodeId))
      .for("update");
    if (
      !run?.postgres ||
      !signer ||
      !confirmedPostgresDetach(previous, signer) ||
      run.postgresDeletion ||
      run.postgresDataRemoved ||
      (input.replacing &&
        (run.executionId !== input.replacing ||
          run.postgresStopReason !== "resize" ||
          run.state !== "stopped" ||
          !isDeepStrictEqual(run.postgresResize?.hardware, hardware) ||
          !isDeepStrictEqual(service.hardware, previous.hardware))) ||
      (input.wake && run.executionId !== input.wake.executionId) ||
      previous.ownerId !== ownerId ||
      previous.projectId !== request.projectId ||
      previous.environmentId !== request.environmentId ||
      previous.hardware.storageBytes !== hardware.storageBytes ||
      !admittedEngine(approval, run.postgres)
    )
      throw new SizeUnavailable();
    if (
      input.origin &&
      (!approval.backups ||
        input.origin.sourceExecutionId !== run.executionId ||
        run.postgresStopReason !== "restore" ||
        !run.stopRequested ||
        run.state !== "stopped")
    )
      throw new SizeUnavailable();
    if (run.postgresOrigin && !run.postgresRestored) {
      // Only a signed detach of the failed target AND the source permits
      // a fresh start on the source. Keep the incomplete copy quarantined.
      const { row, prior } = await detachedSource(
        tx,
        {
          ...previous,
          executionId: run.executionId,
          volumeId: run.volumeId,
        },
        run.postgresOrigin,
      );
      if (
        input.origin ||
        input.wake ||
        input.replacing ||
        row.nodeId !== nodeId ||
        !prior.postgres ||
        !admittedEngine(approval, prior.postgres) ||
        row.hardware.storageBytes !== hardware.storageBytes ||
        !confirmedPostgresDetach(row, signer) ||
        prior.postgresDeletion ||
        prior.postgresDataRemoved
      )
        throw new SizeUnavailable();
      retained = prior.volumeId;
      engine = prior.postgres;
      if (run.postgresOrigin.selection.upgrade)
        postgresRecoveryOf = run.postgresOrigin.selection.submissionId;
      postgresCredentialVolume = prior.postgresCredentialVolume;
    } else {
      const upgrade = input.origin?.selection.upgrade;
      if (
        upgrade &&
        !isDeepStrictEqual(upgrade, postgresUpgrade(approval, run.postgres))
      )
        throw new SizeUnavailable();
      engine = upgrade?.to ?? run.postgres;
      if (
        !input.origin &&
        run.postgresRestore?.upgrade &&
        (run.postgresRestore.state === "fencing" ||
          run.postgresRestore.state === "capturing")
      )
        postgresRecoveryOf = run.postgresRestore.submissionId;
      retained = input.origin ? randomUUID() : run.volumeId;
      postgresCredentialVolume =
        run.postgresCredentialVolume ??
        (input.origin ? run.volumeId : undefined);
    }
    if (input.replacing) {
      postgresRange = run.postgresResize?.range;
      if (run.postgresLoad === "down")
        postgresIdleElapsed = run.postgresIdleElapsed;
    } else if (isDeepStrictEqual(previous.hardware, hardware)) {
      postgresRange = run.postgresRange;
    }
    if (postgresRange) {
      const sizes = postgresSizes(account.plan, hardware, evidence, signer);
      eligibleRange(sizes, postgresRange);
    }
  }
  if (input.origin && !previous) throw new SizeUnavailable();
  const savedIdle = previous?.execution?.postgresIdle;
  const preferredSeconds = savedIdle?.alwaysOn
    ? savedIdle.preferredSeconds
    : savedIdle?.seconds;
  const postgresIdle = {
    version: savedIdle?.version ?? 0,
    preferredSeconds,
    ...postgresIdlePolicy(account.plan, hardware.milliCu, preferredSeconds),
  };
  const postgres = {
    version: engine.version,
    image: engine.image,
    initialize: !retained,
    protectedBytes: allocation.protectedBytes,
  };
  return {
    postgres,
    postgresIdle,
    postgresRange,
    postgresIdleElapsed,
    postgresCredentialVolume,
    postgresRecoveryOf,
    volumeId: retained ?? randomUUID(),
    postgresOrigin: input.origin,
  };
}

// Commit the quarantine and the exact operation before any grant leaves management.
// A crashed caller can inspect or stop this identity, never issue another start.
async function claim(
  tx: Transaction,
  ownerId: string,
  input: Operation,
  build: boolean,
  evidence: unknown,
  approval: PostgresReview | null,
  credentials?: RestoreCredentials,
) {
  if (input.wake) await reserveWake(tx, ownerId, input, input.wake, evidence);
  const scope = await authorize(tx, ownerId, input, build);
  const { account, service, key, request } = scope;
  const { workload, hardware, allocation, nodeId } = request;
  // The node pin alone cannot detect a partially restored disk, generation
  // or release. Even a stop must address the original assignment.
  if (request.execution && !matchesAssignment(request, request.execution))
    throw new ProjectUnavailable();
  if (
    input.postgresResize &&
    (workload !== "database" || !request.execution?.postgres)
  )
    throw new ProjectUnavailable();
  const stoppedFor = request.execution?.postgresStopReason;
  const suspended = stoppedFor === "idle" || stoppedFor === "quota";
  const replacing = stoppedFor === "resize" || stoppedFor === "restore";
  if (
    input.action === "stop" &&
    !input.postgresResize &&
    !input.idle &&
    !input.retirement &&
    !input.recovery &&
    input.expectedSequence === undefined &&
    request.execution &&
    ((suspended &&
      (request.state === "released" || request.execution.pending)) ||
      (replacing && request.execution.pending))
  ) {
    // Cancel automatic recovery without superseding the signed stop.
    // Keep resizeHold until the original writer has provably detached.
    if (request.state === "released")
      await requireIdle(tx, service.id, "database");
    const [latest] = await tx
      .select({ id: starts.requestId })
      .from(starts)
      .where(and(key, latestWriter));
    if (!latest) throw new ProjectUnavailable();
    await tx
      .update(starts)
      .set({
        execution: {
          ...request.execution,
          postgresResize: undefined,
          postgresStopReason: "manual",
        },
      })
      .where(key);
    return null;
  }
  let resize;
  if (input.serviceCommand) {
    const needsStop = await acceptServiceCommand(
      tx,
      input.serviceCommand,
      scope,
      evidence,
    );
    if (!needsStop || needsStop.start) return null;
    if (needsStop.resizeHardware) {
      resize = await reserveResize(
        tx,
        request,
        needsStop.resizeHardware,
        evidence,
      );
    }
  }
  if (
    !nodeId ||
    !allocation ||
    (workload === "database" &&
      (request.release || service.kind !== "database")) ||
    workload === "maintenance"
  )
    throw new ProjectUnavailable();
  const terms = planTerms(request.plan);
  const operationId = randomUUID();
  let action = input.action;
  let execution: Execution;
  let guard = resize?.guard;
  if (input.action === "start") {
    if (
      request.state !== "reserved" ||
      request.execution ||
      account.plan !== request.plan
    )
      throw new SizeUnavailable();
    const saved =
      input.replacing || input.task
        ? hardware
        : selectedHardware(service, request, input.hook);
    const eligible = build
      ? platformHardware(terms, service.kind, "build", evidence)
      : hardwareChoices(terms, service.kind, evidence, input.hook).find(
          (item) => isDeepStrictEqual(item, saved),
        );
    if (!isDeepStrictEqual(eligible, hardware)) throw new SizeUnavailable();

    const writer =
      workload === "database"
        ? await prepareWriter(tx, scope, input, approval, evidence)
        : undefined;
    if (isTaskWorkload(workload) && request.release) {
      if (!input.task || !tasksEnabled) throw new ProjectUnavailable();
    } else if (request.release) await validateRelease(tx, request, service);
    const duration = initialWindowMs(request, input.task?.timeoutMs);
    const available = await verifyBudget(
      tx,
      request,
      evidence,
      hardware.milliCu * duration,
      input.origin ? "target" : undefined,
    );

    // The service row serializes generations, even across coordinator restarts.
    const [clock] = await tx
      .select({
        generation:
          sql<number>`coalesce(max((${starts.execution}->>'generation')::bigint), 0) + 1`.mapWith(
            Number,
          ),
        now: nowMs,
        periodEnd:
          sql<number>`extract(epoch from ((date_trunc('month',clock_timestamp() at time zone 'UTC') + interval '1 month') at time zone 'UTC'))::bigint * 1000 - 1`.mapWith(
            Number,
          ),
      })
      .from(starts)
      .where(
        and(
          eq(starts.serviceId, request.serviceId),
          eq(starts.workload, workload),
        ),
      );
    if (!clock) throw new DefinitionUnavailable();
    execution = {
      generation: clock.generation,
      sequence: 1,
      operationAt: clock.now,
      pending: true,
      leaseIssuedAt: clock.now,
      leaseExpiresAt: clock.now + (request.release?.slot ? overlapMs : leaseMs),
      ...(request.release?.slot
        ? { production: "checking", readyBy: clock.now + readinessMs }
        : {}),
      operationId,
      executionId: randomUUID(),
      ...writer,
      ...(input.replacing && { postgresReplacing: true }),
      ...(input.wake && { postgresWakeFrom: input.wake.executionId }),
      volumeId:
        writer?.volumeId ?? request.release?.resume?.volumeId ?? randomUUID(),
      issuedAt: clock.now,
      expiresAt: input.task
        ? Math.min(clock.now + input.task.timeoutMs, input.task.deadline)
        : writer || request.release?.image
          ? clock.periodEnd
          : clock.now + duration,
      state: "unknown",
    };
    if (input.origin) {
      await restoreSource(
        tx,
        {
          ...request,
          executionId: execution.executionId,
          volumeId: execution.volumeId,
        },
        input.origin,
        account.plan,
        approval,
        execution.postgres,
      );
    }
    guard = and(
      available,
      request.release ? sql`${starts.deadline} > clock_timestamp()` : undefined,
      sql`to_timestamp(${execution.expiresAt}::double precision/1000) < (date_trunc('month',clock_timestamp() at time zone 'UTC') + interval '1 month') at time zone 'UTC'`,
    );
  } else {
    const previous = request.execution;
    if (
      request.state !== "recovery" ||
      !previous ||
      !previous.generation ||
      (input.expectedSequence !== undefined &&
        (previous.sequence !== input.expectedSequence ||
          previous.executionId !== input.expectedExecutionId))
    )
      throw new ProjectUnavailable();
    const [clock] = await tx
      .select({ now: nowMs, month: utcMonth, exhausted: computeExhausted })
      .from(starts)
      .where(key);
    if (!clock) throw new DefinitionUnavailable();
    // The sweep can predate a new UTC grant or an extension. Recheck under
    // the owner lock before issuing a stop for this exact sequence.
    if (
      input.quotaStop &&
      (!clock.exhausted ||
        clock.month !== issueMonth(previous.issuedAt) ||
        previous.stopRequested)
    )
      throw new ProjectUnavailable();
    const now = clock.now;
    if (input.planStop) {
      const periodEnded =
        issueMonth(previous.issuedAt) < clock.month &&
        now >= previous.expiresAt;
      if (
        previous.stopRequested ||
        (!periodEnded && !incompatibleSize(request, account.plan))
      ) {
        throw new ProjectUnavailable();
      }
    }
    if (
      (request.release || previous.postgres) &&
      action === "inspect" &&
      !incidentReason(previous, now)
    )
      throw new ProjectUnavailable();
    // A stop can supersede a start. Once stopping, preserve the command ID
    // until the node replies or its confirmation window closes.
    if (
      previous.stopRequested &&
      previous.pending &&
      now < confirmationDeadline(previous)
    ) {
      throw new ProjectUnavailable();
    }
    const recovery = input.recovery;
    if (
      recovery &&
      (recovery.executionId !== previous.executionId ||
        recovery.generation !== previous.generation ||
        recovery.sequence !== previous.sequence ||
        !incidentReason(previous, now))
    )
      throw new ProjectUnavailable();
    const quotaStop =
      input.quotaStop ||
      (action === "heartbeat" &&
        (request.release || previous.postgres) &&
        clock.exhausted &&
        clock.month === issueMonth(previous.issuedAt));
    if (quotaStop) {
      action = "stop";
      guard = and(computeExhausted, eq(utcMonth, clock.month));
    } else if (
      action === "heartbeat" &&
      previous.taskGrant &&
      (!coversIssuedPlan(account.plan, request.plan) ||
        !(await canContinueTask(tx, evidence, request)))
    ) {
      action = "stop";
    }
    const resumeOnFunding = quotaStop || stoppingForReset(request, input, now);
    execution = {
      ...previous,
      ...(resumeOnFunding && { quotaStop: true }),
      ...(action === "stop" && revokeTaskAccess(previous)),
      ...(resize && { resizeHold: resize.hold }),
      sequence: previous.sequence + 1,
      operationId,
      operationAt: now,
      serviceStop:
        action === "stop" && !!(previous.postgres || request.release?.image),
      pending: true,
      state: "unknown",
    };
    if (action === "stop") {
      if (previous.taskGrant) {
        if (previous.stopRequested) execution.taskStopUnconfirmed = true;
        execution.taskGraceUntil ??= Math.min(
          now + taskGraceMs,
          previous.leaseExpiresAt,
          previous.expiresAt,
        );
      }
      if (previous.postgres) {
        if (input.postgresResize) {
          const reservation = await preparePostgresResize(
            tx,
            scope,
            input.postgresResize,
            now,
            evidence,
            approval,
            credentials,
            input.restore,
          );
          if (!reservation) return null;
          guard = reservation.guard;
          execution.resizeHold = reservation.hold;
          if (input.restore && previous.postgresRestore) {
            execution.postgresRestore = {
              ...previous.postgresRestore,
              state: "fencing",
              systemId: input.restore.systemId,
            };
            execution.postgresStopReason = "restore";
          } else {
            execution.postgresResize = reservation.change;
            execution.postgresStopReason = "resize";
          }
        } else if (input.idle) {
          const idle = postgresIdlePolicy(
            account.plan,
            hardware.milliCu,
            previous.postgresIdle?.seconds,
          );
          const storage = previous.postgresStorage;
          if (
            checkingBackup(previous) ||
            !idle.seconds ||
            (previous.postgresIdle?.version ?? 0) !== input.idle.version ||
            previous.postgresGrant !== input.idle.grant ||
            !admittedEngine(approval, previous.postgres) ||
            previous.pending ||
            previous.stopRequested ||
            previous.state !== "running" ||
            previous.stage !== "ready" ||
            !previous.postgresReady ||
            !previous.postgresQuota ||
            !previous.heartbeatAt ||
            now >= previous.heartbeatAt + renewalMs ||
            now >= Math.min(previous.leaseExpiresAt, previous.expiresAt) ||
            storage?.pressure !== "normal" ||
            now - storage.observedAt >= 5000 ||
            !(await input.idle.confirm(idle.seconds))
          )
            throw new ProjectUnavailable();
          execution.postgresStopReason = "idle";
        } else if (input.retirement) {
          execution.postgresStopReason = "retirement";
        } else if (input.recovery || previous.recoveryOperator) {
          execution.postgresStopReason = "administrative";
        } else if (
          previous.postgresStopReason &&
          previous.postgresStopReason !== "idle" &&
          previous.postgresStopReason !== "resize" &&
          previous.postgresStopReason !== "restore"
        ) {
          execution.postgresStopReason = previous.postgresStopReason;
        } else if (resumeOnFunding) {
          execution.postgresStopReason = "quota";
        } else if (input.expectedSequence !== undefined) {
          execution.postgresStopReason =
            previous.postgresStorage?.pressure === "suspended"
              ? "pressure"
              : "lease";
        } else {
          execution.postgresStopReason = "manual";
        }
      }
      const reason = input.intent === "rollback" ? "owner" : "recovery";
      await rollback(tx, request, service, execution, reason);
      if (previous.production === "checking") {
        execution.production =
          now >= Math.min(previous.readyBy!, previous.issuedAt + readinessMs)
            ? "timedOut"
            : "cancelled";
        if (execution.production === "timedOut") {
          await recordProductionNotice(tx, request, "timedOut");
        }
      }
      execution.stopRequested = true;
      if (recovery) execution.recoveryOperator = recovery.operatorId;
      if (input.expectedSequence !== undefined) execution.automaticStopAt = now;
    }
    if (action === "heartbeat") {
      const last = previous.heartbeatAt;
      const deadline = Math.min(previous.leaseExpiresAt, previous.expiresAt);
      const initial =
        request.release?.slot && previous.leaseIssuedAt === previous.issuedAt;
      const canExtend =
        !initial ||
        (previous.production === "serving" &&
          !(await productionApps(tx, service, request.environmentId)).some(
            (row) =>
              row.item.release?.id === request.release?.replaces &&
              row.item.state === "recovery",
          ));
      const renew = canExtend && now >= previous.leaseIssuedAt + renewalMs;
      const interval =
        previous.taskGrant &&
        previous.expiresAt <= now + heartbeatMs + finalTaskPollMs
          ? finalTaskPollMs
          : heartbeatMs;
      if (
        !last ||
        previous.pending ||
        previous.state !== "running" ||
        previous.stopRequested ||
        now < last ||
        (!renew && now < last + interval) ||
        now >= last + renewalMs ||
        now >= deadline
      )
        throw new ProjectUnavailable();
      execution.state = "running";
      if (renew) {
        if (
          !coversIssuedPlan(account.plan, request.plan) ||
          (previous.postgres && !admittedEngine(approval, previous.postgres)) ||
          (request.release && !releasesEnabled)
        )
          throw new SizeUnavailable();
        const capacity = await verifiedCapacity(tx, request, evidence);
        guard = capacity.guard;
        if (budget(request, now + leaseMs) <= capacity.remaining) {
          action = "renew";
          execution.leaseIssuedAt = now;
          execution.leaseExpiresAt = now + leaseMs;
        } else {
          // A competing hold can prevent an extension. Keep observing the
          // original lease without extending it or losing healthy contact.
          if (budget(request) > capacity.remaining) throw new SizeUnavailable();
          if (now < last + interval) return null;
        }
      }
      guard = and(
        guard,
        sql`${nowMs} < ${Math.min(last + renewalMs, deadline)}::bigint`,
      );
    }
  }
  const [node] = await tx
    .select()
    .from(nodes)
    .where(and(eq(nodes.id, nodeId), isNull(nodes.revokedAt)))
    .for("update");
  if (
    !node?.enrolledAt ||
    request.nodeRevision === null ||
    node.revision < request.nodeRevision
  )
    throw new ProjectUnavailable();
  if (node.drainingAt && action !== "stop") throw new ProjectUnavailable();
  if (node.drainingAt && execution.postgresStopReason === "lease")
    execution.postgresStopReason = "administrative";
  if (input.recovery && node.ownerId !== input.recovery.operatorId)
    throw new ProjectUnavailable();
  const command = executionCommand(request, execution, node, action);
  if (input.task || execution.taskGrant)
    execution.taskGrant = buildGrant(command);
  if (action === "start") {
    execution.issuedIdentity = executionIdentity(request, execution);
    execution.issuedNodeId = nodeId;
    if (execution.postgres) execution.postgresGrant = buildGrant(command);
  }
  if (action === "start" && build && request.release) {
    if (request.release.provenance?.outcome !== "staged")
      throw new SizeUnavailable();
    execution.buildGrant = buildGrant(command);
  }
  const [claimed] = await tx
    .update(starts)
    .set({ state: "recovery", execution, nodeRevision: node.revision })
    .where(and(key, guard))
    .returning();
  if (!claimed) throw new SizeUnavailable();
  if (input.recovery) {
    await tx.insert(SecurityAudit).values({
      principalId: input.recovery.operatorId,
      nodeId: node.id,
      subjectId: execution.executionId,
      revision: execution.sequence,
      category: "command",
      actor: "Operator",
      action: "Recovery stop requested",
    });
  }
  if (input.wake)
    await input.wake.authorize(tx, {
      ...command,
      postgresCredentialVolume: execution.postgresCredentialVolume,
    });
  return {
    command,
    publicKey: node.publicKey,
    timeoutMs: confirmationDeadline(execution) - execution.operationAt,
  };
}

function transaction<A>(apply: (tx: Transaction) => Promise<A>) {
  return Effect.tryPromise({
    try: () => database.transaction(apply),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ||
      cause instanceof StartInProgress ||
      cause instanceof SizeUnavailable ||
      cause instanceof ResizeUnavailable ||
      cause instanceof ReviewChanged
        ? cause
        : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
}

type RestoreCredentials = {
  root: SecretRoot["Service"];
  custody: SecretCustody["Service"];
};

// The custody connection opens lazily, only on a restore. Join the entire
// database callback before releasing custody and before any node I/O.
const executionTransaction = Effect.fnUntraced(
  function* <A>(
    apply: (tx: Transaction, credentials: RestoreCredentials) => Promise<A>,
  ) {
    const root = yield* SecretRoot;
    const custody = yield* SecretCustody;
    return yield* transaction((tx) => apply(tx, { root, custody }));
  },
  Effect.provide(SecretRoot.layer),
  Effect.provide(SecretCustody.layer),
  Effect.scoped,
);

type Claim = NonNullable<Awaited<ReturnType<typeof claim>>>;

const execute = Effect.fn("execute")(function* (
  ownerId: string,
  input: Operation,
  build: boolean,
) {
  const evidence = yield* RuntimeEvidence;
  const approval = yield* PostgresAdmission;
  const claimed = yield* executionTransaction((tx, credentials) =>
    claim(tx, ownerId, input, build, evidence, approval, credentials),
  );
  if (!claimed) return;
  const replacement = yield* deliver(input, claimed);
  if (replacement) yield* deliver(replacement.input, replacement.claimed);
});

const deliver = Effect.fn("deliverExecution")(function* (
  input: Operation,
  claimed: Claim,
) {
  const evidence = yield* RuntimeEvidence;
  const approval = yield* PostgresAdmission;
  const { command, publicKey } = claimed;
  const ownerId = command.ownerId;
  const build = command.workload === "build";
  const proof = yield* requestExecutionProof(
    command,
    publicKey,
    settings.publisherPublicKey,
  ).pipe(
    Effect.timeoutOrElse({
      duration: claimed.timeoutMs,
      orElse: () => Effect.succeed(null),
    }),
  );
  const result = proof?.observation;
  const followup = yield* executionTransaction(async (tx, credentials) => {
    const { request, key, service, account } = await authorize(
      tx,
      ownerId,
      input,
      build,
      true,
    );
    const run = request.execution;
    if (
      request.state !== "recovery" ||
      request.nodeId !== command.nodeId ||
      !run?.pending ||
      run.operationId !== command.operationId ||
      run.generation !== command.generation ||
      run.sequence !== command.sequence ||
      run.executionId !== command.executionId ||
      run.volumeId !== command.volumeId ||
      run.leaseIssuedAt !== command.leaseIssuedAt ||
      run.leaseExpiresAt !== command.leaseExpiresAt
    )
      return;
    const [node] = await tx
      .select()
      .from(nodes)
      .where(
        and(
          eq(nodes.id, command.nodeId),
          eq(nodes.publicKey, publicKey),
          isNull(nodes.revokedAt),
        ),
      )
      .for("update");
    if (
      !node?.enrolledAt ||
      request.nodeRevision === null ||
      node.revision < request.nodeRevision ||
      (node.drainingAt && command.action !== "stop")
    )
      return;
    const [clock] = await tx.select({ now: nowMs }).from(starts).where(key);
    if (!clock) throw new DefinitionUnavailable();
    const now = clock.now;
    const late = now < run.operationAt || now >= confirmationDeadline(run);
    const differentGuest =
      result?.state === "running" &&
      run.bootId &&
      (run.bootId !== result.bootId ||
        run.credentialId !== result.credentialId);
    const expired = now >= Math.min(run.expiresAt, run.leaseExpiresAt);
    // The node attested the pre-I/O command. A partial restore during
    // delivery must not settle another size, release or UTC interval.
    const sameScope =
      matchesAssignment(request, run) &&
      isDeepStrictEqual(
        command,
        executionCommand(request, run, node, command.action),
      );
    if (
      !proof ||
      !result ||
      !sameScope ||
      late ||
      (result.state === "running" && (differentGuest || run.guestChanged)) ||
      (result.runningMs !== undefined &&
        result.runningMs < (run.runningMs ?? 0)) ||
      (run.postgres &&
        result.state === "running" &&
        (result.stage !== "ready" || !run.postgresReady)) ||
      (result.state === "running" && (run.stopRequested || expired))
    ) {
      await rollback(tx, request, service, run);
      await tx
        .update(starts)
        .set({
          execution: {
            ...run,
            ...revokeTaskAccess(run),
            // Conflicting identities require cleanup. A later heartbeat
            // from either boot cannot establish exclusive authority.
            ...(differentGuest && { guestChanged: true }),
            pending: false,
            state: "unknown",
          },
        })
        .where(key);
      return;
    }
    if (result.state === "running") {
      const observed: Execution = {
        ...run,
        ...result,
        pending: false,
        heartbeatAt: now,
      };
      let guard;
      const restoring = run.postgresOrigin && !run.postgresRestored;
      if (run.postgresReplacing || restoring) {
        // A recovered start may belong to an older review. Keep the
        // writer quarantined until the entire policy is admissible again.
        try {
          const sizes = postgresSizes(
            account.plan,
            request.hardware,
            evidence,
            node,
          );
          if (
            !coversIssuedPlan(account.plan, request.plan) ||
            !admittedEngine(approval, run.postgres) ||
            !sizes.length
          )
            throw new SizeUnavailable();
          if (run.postgresRange) eligibleRange(sizes, run.postgresRange);
          if (restoring && run.postgresOrigin) {
            if (
              !approval?.backups ||
              run.postgresStaged !== run.postgresOrigin.selection.digest ||
              run.issuedIdentity !== executionIdentity(request, run) ||
              !isDeepStrictEqual(request.hardware, service.hardware) ||
              run.postgresStorage?.pressure !== "normal" ||
              now - run.postgresStorage.observedAt >= 5000
            )
              throw new SizeUnavailable();
            await restoreSource(
              tx,
              command,
              run.postgresOrigin,
              account.plan,
              approval,
              run.postgres,
            );
            // A lost reply can outlive either credential. Require both current
            // envelopes again before accepting the recovered writer.
            await requireCredentials(
              tx,
              request,
              run,
              credentials.root,
              credentials.custody,
            );
            observed.postgresRestored = true;
          }
          guard = await verifyBudget(tx, request, evidence);
        } catch (error) {
          if (!(error instanceof SizeUnavailable) && !restoring) throw error;
          await tx
            .update(starts)
            .set({ execution: { ...run, pending: false, state: "unknown" } })
            .where(key);
          return;
        }
        await tx
          .update(ProjectServices)
          .set({ hardware: request.hardware })
          .where(eq(ProjectServices.id, service.id));
        observed.postgresReplacing = undefined;
      }
      if (observed.production === "checking" && result.stage === "ready") {
        try {
          if (!coversIssuedPlan(account.plan, request.plan))
            throw new SizeUnavailable();
          await validateRelease(tx, request, service);
          guard = await verifyBudget(tx, request, evidence);
        } catch (cause) {
          if (!(cause instanceof SizeUnavailable)) throw cause;
          observed.production = "superseded";
        }
      }
      if (request.release?.slot)
        await observeProduction(tx, request, service, observed, now);
      if (
        request.release?.resume?.resize &&
        run.production === "checking" &&
        observed.production === "serving"
      ) {
        // Keep the last working size until readiness and the route commit together.
        await tx
          .update(ProjectServices)
          .set({ hardware: request.hardware })
          .where(eq(ProjectServices.id, service.id));
      }
      const [saved] = await tx
        .update(starts)
        .set({
          execution: observed,
        })
        .where(
          and(
            key,
            guard,
            sql`${nowMs} < ${Math.min(run.expiresAt, run.leaseExpiresAt, run.operationAt + confirmationMs)}::bigint`,
            run.production === "checking" &&
              (observed.production === "serving" ||
                observed.production === "verifying")
              ? sql`${nowMs} < ${Math.min(run.readyBy!, run.issuedAt + readinessMs)}::bigint`
              : undefined,
          ),
        )
        .returning({ id: starts.requestId });
      if (!saved) throw new SizeUnavailable();
      if (result.runningMs !== undefined) {
        await recordUsage(tx, request, result.runningMs);
      }
      if (run.taskGrant)
        return {
          guest: {
            command,
            bootId: result.bootId,
            credentialId: result.credentialId,
          },
        };
      return;
    }
    const provenance = request.release?.provenance;
    await rollback(tx, request, service, run);
    const publication =
      !run.stopRequested &&
      !expired &&
      provenance?.outcome === "published" &&
      isDeepStrictEqual(provenance.receipt, result.publication)
        ? result.publication
        : undefined;
    const [released] = await tx
      .update(starts)
      .set({
        state: "released",
        execution: {
          ...run,
          publication,
          ...revokeTaskAccess(run),
          resizeHold: undefined,
          pending: false,
          state: result.state,
          confirmedAt: now,
          runningMs: result.runningMs,
          retainedVolumeId: result.retainedVolumeId,
          cleanupReceipt: proof.receipt,
        },
      })
      .where(key)
      .returning();
    if (
      released &&
      run.recoveryOperator &&
      node.ownerId === run.recoveryOperator
    ) {
      await tx.insert(SecurityAudit).values({
        principalId: node.ownerId,
        nodeId: node.id,
        subjectId: run.executionId,
        revision: run.sequence,
        category: "command",
        actor: "Runtime controller",
        action: "Recovery stop confirmed",
      });
    }
    if (released && result.runningMs !== undefined) {
      if (run.taskGrant) {
        await finishTask(tx, released, account.terms, !!service.retirement);
      }
      const exhausted = await recordUsage(tx, request, result.runningMs);
      // Exhaustion may coincide with the last idle interval. Preserve the
      // independent stop even if the grant is replenished before reconnect.
      if (
        exhausted &&
        (released.execution?.postgresStopReason === "idle" ||
          released.execution?.postgresStopReason === "resize" ||
          released.execution?.postgresStopReason === "restore")
      ) {
        await tx
          .update(starts)
          .set({
            execution: { ...released.execution, postgresStopReason: "quota" },
          })
          .where(key);
        if (!service.retirement) return;
      }
    }
    if (service.retirement) {
      if (!released) throw new DefinitionUnavailable();
      // Settle usage, return the hold and finish this exact target together.
      // Never issue the successor of a retired restart, resize or build.
      const pending = service.retirement.pending.filter(
        (item) =>
          !("requestId" in item) || item.requestId !== request.requestId,
      );
      await tx
        .update(ProjectServices)
        .set({ retirement: { ...service.retirement, pending } })
        .where(eq(ProjectServices.id, service.id));
      return;
    }
    // A later inspection or operator stop can supply the missing evidence
    // after a lost reply. Commit the successor only with that exact proof.
    const selection = run.postgresRestore;
    const origin: PostgresOrigin | undefined =
      run.postgresStopReason === "restore" &&
      selection?.state === "fencing" &&
      selection.systemId &&
      approval?.backups
        ? {
            sourceExecutionId: run.executionId,
            sourceVolumeId: run.volumeId,
            sourceRequestId: request.requestId,
            selection,
            systemId: selection.systemId,
          }
        : undefined;
    const replacement = origin
      ? request.hardware
      : run.postgresStopReason === "resize"
        ? run.postgresResize?.hardware
        : undefined;
    if (
      released &&
      replacement &&
      run.stopRequested &&
      result.state === "stopped" &&
      !run.recoveryOperator &&
      !run.automaticStopAt &&
      request.plan === account.plan &&
      admittedEngine(approval, run.postgres) &&
      run.issuedIdentity === executionIdentity(request, run)
    ) {
      const hardware = replacement;
      const next: Operation = {
        projectId: request.projectId,
        serviceId: request.serviceId,
        requestId: randomUUID(),
        replacing: origin ? undefined : run.executionId,
        origin,
        action: "start",
      };
      // Keep the detach and settlement even if capacity or eligibility
      // changed. Only dispatch the claimed grant after the outer commit.
      try {
        return await tx.transaction(async (handoff) => {
          await reserveDatabase(
            handoff,
            request,
            next.requestId,
            hardware,
            account.plan,
            evidence,
            origin ? "target" : undefined,
          );
          const successor = await claim(
            handoff,
            ownerId,
            next,
            false,
            evidence,
            approval,
          );
          if (!successor) throw new SizeUnavailable();
          return { input: next, claimed: successor };
        });
      } catch (error) {
        if (
          !(
            error instanceof SizeUnavailable ||
            error instanceof ProjectUnavailable ||
            (origin && error instanceof SecretError)
          )
        )
          throw error;
        return;
      }
    }
    if (
      released &&
      run.production === "serving" &&
      run.stopRequested &&
      !node.drainingAt &&
      releasesEnabled
    ) {
      const [restart] = await tx
        .select()
        .from(operations)
        .where(
          and(
            eq(operations.ownerId, ownerId),
            eq(operations.serviceId, service.id),
            eq(operations.targetRequestId, request.requestId),
            eq(operations.generation, run.generation),
          ),
        )
        .orderBy(desc(operations.version))
        .limit(1);
      if (
        (restart?.action === "restart" || restart?.action === "resize") &&
        request.plan === account.plan &&
        isDeepStrictEqual(
          request.hardware,
          runtimeChoice(service, request.plan, evidence),
        )
      ) {
        await resumeService(
          tx,
          released,
          service,
          restart.operationId,
          evidence,
          restart.action,
          restart.resizeHardware ?? undefined,
        );
      }
    }
    if (publication && released?.release && releasesEnabled) {
      await queueImage(
        tx,
        released,
        service,
        publication.image,
        evidence,
        account.plan,
      );
    }
  });
  if (followup && "guest" in followup) {
    const { exchangeGuest } = yield* Effect.promise(
      () => import("./task-broker"),
    );
    yield* exchangeGuest(followup.guest);
    return;
  }
  return followup;
});

// A successor must still have evidence for the exact guest whose cleanup
// released capacity. Do not rely on a populated receipt alone.
function confirmedExecutionStop(row: Start, node: typeof nodes.$inferSelect) {
  return !!confirmedStopReport(row, node);
}

export function confirmedStopReport(
  row: Start,
  node: typeof nodes.$inferSelect,
) {
  if (row.execution?.runningMs === undefined) return false;
  return confirmedCleanupReport(row, node);
}

// Diagnostic VM checks have signed cleanup but no metered duration.
export function confirmedCleanupReport(
  row: Start,
  node: typeof nodes.$inferSelect,
) {
  const run = row.execution;
  if (
    !run?.cleanupReceipt ||
    !run.confirmedAt ||
    run.pending ||
    ((row.release || run.postgres) && run.runningMs === undefined) ||
    row.nodeId !== node.id ||
    !matchesAssignment(row, run)
  )
    return false;
  const report = authenticatedExecutionReport(
    run.cleanupReceipt,
    node.publicKey,
  );
  if (!report) return false;
  const { scope, observation } = report;
  return (
    observation.state !== "running" &&
    observation.state === run.state &&
    observation.retainedVolumeId === run.retainedVolumeId &&
    observation.runningMs === run.runningMs &&
    isDeepStrictEqual(scope, executionCommand(row, run, node, scope.action)) &&
    report
  );
}

export const dispatchTask = Effect.fn("dispatchTask")(function* (
  notification: unknown,
) {
  if (
    !tasksEnabled ||
    !Schema.is(Schema.String.check(Schema.isUUID()))(notification)
  )
    return;
  const evidence = yield* RuntimeEvidence;
  const delivery = yield* transaction(async (tx) => {
    const prepared = await prepareTask(
      tx,
      notification,
      evidence,
      confirmedExecutionStop,
    );
    if (!prepared) return;
    const { ownerId, operation } = prepared;
    const claimed = await claim(tx, ownerId, operation, false, evidence, null);
    if (!claimed) throw new ProjectUnavailable();
    await prepared.commit();
    return { operation, claimed };
  }).pipe(
    Effect.catchTag(
      ["SizeUnavailable", "StartInProgress", "ProjectUnavailable"],
      () => Effect.succeed(undefined),
    ),
  );
  if (delivery) yield* deliver(delivery.operation, delivery.claimed);
});

export function checkExecution(ownerId: string, input: Input) {
  return execute(ownerId, input, false);
}

export function restorePostgres(
  target: {
    ownerId: string;
    projectId: number;
    serviceId: string;
    requestId: string;
    executionId: string;
    environmentId: string;
  },
  run: Execution,
  milliCu: number,
  restore: NonNullable<Operation["restore"]>,
) {
  return execute(
    target.ownerId,
    {
      projectId: target.projectId,
      serviceId: target.serviceId,
      requestId: target.requestId,
      action: "stop",
      postgresResize: {
        environmentId: target.environmentId,
        executionId: target.executionId,
        version: run.postgresSizeVersion ?? 0,
        choice: run.postgresRange
          ? { range: run.postgresRange }
          : { cu: milliCu / 1000 },
      },
      restore,
    },
    false,
  );
}

export function resizePostgres(
  target: {
    ownerId: string;
    projectId: number;
    serviceId: string;
    requestId: string;
    environmentId: string;
    executionId: string;
  },
  version: number,
  choice: SizeChoice,
) {
  return execute(
    target.ownerId,
    {
      projectId: target.projectId,
      serviceId: target.serviceId,
      requestId: target.requestId,
      action: "stop",
      postgresResize: {
        environmentId: target.environmentId,
        executionId: target.executionId,
        version,
        choice,
      },
    },
    false,
  );
}

// Keep scaling separate from the heartbeat loop. A slow node stop must
// never delay renewal of another service's lease.
export const autoscalePostgres = Effect.fn("autoscalePostgres")(function* () {
  if (!(yield* PostgresAdmission)) return;
  const due = yield* Effect.tryPromise({
    try: () =>
      database
        .select()
        .from(starts)
        .where(
          and(
            eq(starts.workload, "database"),
            eq(starts.state, "recovery"),
            sql`${starts.execution}->>'state'='running'
        and ${starts.execution}->>'pending'='false'
        and ${starts.execution}->>'postgresLoad' in ('up','down')`,
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  yield* Effect.forEach(
    due,
    (item) => {
      const run = item.execution!;
      return execute(
        item.ownerId,
        {
          projectId: item.projectId,
          serviceId: item.serviceId,
          requestId: item.requestId,
          action: "stop",
          postgresResize: {
            executionId: run.executionId,
            environmentId: item.environmentId,
            version: run.postgresSizeVersion ?? 0,
            choice: { load: run.postgresLoad! },
          },
        },
        false,
      ).pipe(Effect.ignore);
    },
    { concurrency: 4, discard: true },
  );
});

export function wakePostgres(
  target: {
    ownerId: string;
    projectId: number;
    serviceId: string;
    requestId: string;
    executionId: string;
  },
  authorize: NonNullable<Operation["wake"]>["authorize"],
) {
  return execute(
    target.ownerId,
    {
      action: "start",
      projectId: target.projectId,
      serviceId: target.serviceId,
      requestId: randomUUID(),
      wake: {
        requestId: target.requestId,
        executionId: target.executionId,
        authorize,
      },
    },
    false,
  );
}

// Only the broker holding this exact writer grant can propose inactivity.
export function suspendIdlePostgres(
  command: ExecutionCommand,
  idle: NonNullable<Operation["idle"]>,
) {
  return execute(
    command.ownerId,
    {
      action: "stop",
      projectId: command.projectId,
      serviceId: command.serviceId,
      requestId: command.requestId,
      idle,
    },
    false,
  );
}

export function stopRetiredExecution(
  ownerId: string,
  service: { projectId: number; serviceId: string },
  target: RetirementTarget,
) {
  return execute(
    ownerId,
    {
      action: "stop",
      retirement: true,
      projectId: service.projectId,
      serviceId: service.serviceId,
      requestId: target.requestId,
      releaseId: target.releaseId ?? undefined,
      hook: target.workload === "customer-hook-attempt",
    },
    target.workload === "build",
  );
}

export const controlService = Effect.fn("controlService")(function* (
  ownerId: string,
  input: typeof ServiceCommand.Type,
) {
  yield* execute(
    ownerId,
    {
      projectId: input.projectId,
      serviceId: input.serviceId,
      requestId: input.requestId,
      releaseId: input.releaseId,
      action: input.action === "start" ? "start" : "stop",
      serviceCommand: input,
    },
    false,
  );
  return { operationId: input.operationId };
});

// The original UTC grant must still exist. A missing current grant is
// normal at rollover. Admission opens it under the account lock.
const allowanceReturned = sql`exists (
  select 1 from ${grants} g
  where g."ownerId"=${starts.ownerId}
    and g."monthStart"=date_trunc('month',
      to_timestamp((${starts.execution}->>'issuedAt')::double precision/1000)
      at time zone 'UTC')::date
    and (g."monthStart" < (${utcMonth})::date or
      (g."monthStart" = (${utcMonth})::date and
        (${starts.execution}->>'expiresAt')::bigint > ${nowMs} +
          case when ${starts.workload}='database' then ${limits.databaseStopGraceSeconds * 1000}::bigint
          else ${limits.serviceStopGraceSeconds * 1000}::bigint end and
        g."restoredAt" >= to_timestamp((${starts.execution}->>'issuedAt')::double precision/1000)))
) and not ${computeExhausted}`;

// An unsuccessful or cancelled reservation never became a writer. A
// newer issued generation, even an uncertain one, fences its predecessor.
const latestWriter = sql`not exists (
  select 1 from ${starts} newer
  where newer."serviceId"=${starts.serviceId} and newer.workload='database'
    and (newer.execution->>'generation')::bigint > (${starts.execution}->>'generation')::bigint
)`;

async function reserveRestoredApp(
  tx: Transaction,
  scope: Awaited<ReturnType<typeof authorize>>,
  evidence: unknown,
  approval: PostgresReview | null,
) {
  const { request } = scope;
  const { ownerId, projectId, serviceId, requestId, execution, release } =
    request;
  if (execution?.production !== "serving" || !release) return;

  const [latest] = await tx
    .select({ version: operations.version, generation: operations.generation })
    .from(operations)
    .where(
      and(eq(operations.ownerId, ownerId), eq(operations.serviceId, serviceId)),
    )
    .orderBy(desc(operations.version))
    .limit(1);
  // A later operation already consumed this stop, even if its new guest
  // failed readiness or the owner cancelled it before it started.
  if (latest && latest.generation >= execution.generation) return;
  if (!(await readyDependencies(tx, request, approval))) return;

  const accepted = await acceptServiceCommand(
    tx,
    {
      projectId,
      serviceId,
      requestId,
      action: "start",
      releaseId: release.id,
      generation: execution.generation,
      operationId: randomUUID(),
      version: latest?.version ?? 0,
    },
    scope,
    evidence,
  );
  if (accepted?.start?.state !== "reserved") throw new SizeUnavailable();
  return accepted.start.requestId;
}

type QuotaStop = Pick<
  Start,
  "ownerId" | "projectId" | "serviceId" | "requestId"
> & {
  executionId: string;
  releaseId: string | null;
};

// Reconstruct the command under the same locks as a manual start. Its
// reservation and first claim commit together so two passes cannot issue
// different generations, or leave a delayed start behind a manual stop.
const restoreService = Effect.fn("restoreService")(function* (item: QuotaStop) {
  const evidence = yield* RuntimeEvidence;
  const approval = yield* PostgresAdmission;
  const { ownerId, projectId, serviceId, requestId } = item;
  const input: Operation = {
    action: "start",
    projectId,
    serviceId,
    requestId,
    releaseId: item.releaseId ?? undefined,
  };
  const delivery = yield* transaction(async (tx) => {
    const scope = await authorize(tx, ownerId, input, false);
    const { key, request } = scope;
    const run = request.execution;
    if (
      request.state !== "released" ||
      !run?.quotaStop ||
      !run.stopRequested ||
      run.state !== "stopped" ||
      run.recoveryOperator ||
      run.executionId !== item.executionId
    )
      return;
    const [signer] = await tx
      .select({ node: nodes })
      .from(starts)
      .innerJoin(nodes, eq(nodes.id, starts.nodeId))
      .where(
        and(
          key,
          allowanceReturned,
          isNull(nodes.revokedAt),
          request.workload === "database" ? latestWriter : undefined,
        ),
      );
    if (!signer || !confirmedDetach(request, signer.node)) return;
    let nextId;
    if (request.workload === "database") {
      if (
        !approval ||
        run.postgresStopReason !== "quota" ||
        !run.postgresReady ||
        !run.postgresQuota ||
        run.stage !== "ready" ||
        run.postgresStorage?.pressure !== "normal" ||
        !isDeepStrictEqual(scope.service.hardware, request.hardware)
      )
        return;
      await requireIdle(tx, serviceId, "database");
      nextId = randomUUID();
      await reserveDatabase(
        tx,
        request,
        nextId,
        request.hardware,
        scope.account.plan,
        evidence,
      );
    } else {
      nextId = await reserveRestoredApp(tx, scope, evidence, approval);
      if (!nextId) return;
    }

    const next = { ...input, requestId: nextId };
    const claimed = await claim(tx, ownerId, next, false, evidence, approval);
    if (!claimed) throw new SizeUnavailable();
    return { next, claimed };
  });
  if (delivery) yield* deliver(delivery.next, delivery.claimed);
});

export const restoreQuotaStops = Effect.fn("restoreQuotaStops")(function* () {
  const approval = yield* PostgresAdmission;
  if (!releasesEnabled && !approval) return;
  const stopped = yield* transaction((tx) =>
    tx
      .select({
        ownerId: starts.ownerId,
        projectId: starts.projectId,
        serviceId: starts.serviceId,
        requestId: starts.requestId,
        releaseId: sql<string | null>`${starts.release}->>'id'`,
        executionId: sql<string>`${starts.execution}->>'executionId'`,
      })
      .from(starts)
      .innerJoin(Projects, eq(Projects.id, starts.projectId))
      .innerJoin(ProjectServices, eq(ProjectServices.id, starts.serviceId))
      .where(
        and(
          eq(Projects.resourceStatus, "active"),
          eq(Projects.userId, starts.ownerId),
          eq(Projects.productionEnvironmentId, starts.environmentId),
          eq(ProjectServices.projectId, starts.projectId),
          eq(ProjectServices.createdBy, starts.ownerId),
          isNull(ProjectServices.retirement),
          eq(starts.state, "released"),
          sql`${starts.execution}->>'quotaStop'='true'`,
          allowanceReturned,
          sql`((${!!approval} and ${starts.workload}='database'
        and ${starts.execution}->>'postgresStopReason'='quota' and ${latestWriter})
        or (${releasesEnabled} and ${starts.workload} in ('frontend','backend')
        and ${starts.execution}->>'production'='serving'
        and not exists (select 1 from ${operations} op
          where op."serviceId"=${starts.serviceId} and op."targetRequestId"=${starts.requestId})))`,
        ),
      ),
  );
  yield* Effect.forEach(
    stopped,
    (item) => restoreService(item).pipe(Effect.ignore),
    {
      concurrency: 4,
      discard: true,
    },
  );
});

// An operator chooses a specific incident. Only the server resolves the
// customer identity and service. Claim checks the selection again under lock.
export const recoverExecution = Effect.fn("recoverExecution")(function* (
  operatorId: string,
  selection: Recovery,
) {
  const [row] = yield* Effect.tryPromise({
    try: () =>
      operatorHolds(operatorId).where(
        and(
          eq(starts.state, "recovery"),
          sql`${starts.execution}->>'executionId' = ${selection.executionId}`,
        ),
      ),
    catch: () => new DefinitionUnavailable(),
  });
  if (!row) return yield* new ProjectUnavailable();
  const { request } = row;
  yield* execute(
    request.ownerId,
    {
      action: "stop",
      projectId: request.projectId,
      serviceId: request.serviceId,
      requestId: request.requestId,
      hook: request.workload === "customer-hook-attempt",
      recovery: { ...selection, operatorId },
    },
    request.workload === "build",
  );
});

// Builds remain coordinator-only, with their separately approved build profile.
export function checkBuildExecution(ownerId: string, input: Input) {
  return execute(ownerId, input, true);
}

export const ReleaseControl = Schema.Struct({
  action: Schema.Literals(["inspect", "stop"]),
  intent: Schema.Literals([
    "build",
    "service",
    "replacement",
    "rollback",
    "previous",
  ]),
  projectId: CancelRequest.fields.projectId,
  serviceId: CancelRequest.fields.serviceId,
  requestId: CancelRequest.fields.requestId,
  releaseId: Schema.String.check(Schema.isUUID()),
  build: Schema.Boolean,
});

export const controlRelease = Effect.fn("controlRelease")(function* (
  ownerId: string,
  input: typeof ReleaseControl.Type,
) {
  const issued = yield* transaction(async (tx) => {
    const { key, request } = await authorize(tx, ownerId, input, input.build);
    if (request.release?.id !== input.releaseId) throw new ProjectUnavailable();
    if (
      input.action === "stop" &&
      (request.state === "reserved" ||
        request.state === "waiting" ||
        request.state === "queued")
    ) {
      await tx
        .update(starts)
        .set({ state: "released", reason: null })
        .where(key);
    }
    return request.state === "recovery";
  });
  if (issued) yield* execute(ownerId, input, input.build);
});

// A reserved release row is the durable dispatch intent. A lost response
// leaves the issued row in recovery, never eligible for another start.
export const dispatchReleases = Effect.fn("dispatchReleases")(function* () {
  if (!releasesEnabled) return;
  yield* admitQueuedPushes();
  const pending = yield* Effect.tryPromise({
    try: () =>
      database
        .select()
        .from(starts)
        .where(
          and(
            eq(starts.state, "reserved"),
            isNotNull(starts.release),
            sql`${starts.workload} not in ('task-attempt','customer-hook-attempt')`,
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  yield* Effect.forEach(
    pending,
    (item) =>
      Effect.gen(function* () {
        if (!item.release) return;
        const build = item.workload === "build";
        const operation: Operation = {
          projectId: item.projectId,
          serviceId: item.serviceId,
          requestId: item.requestId,
          action: "start",
          releaseId: item.release.id,
        };
        const ready = !build || (yield* stageSource(item));
        if (ready) {
          const issued = yield* execute(item.ownerId, operation, build).pipe(
            Effect.isSuccess,
          );
          if (issued) return;
        }
        yield* transaction(async (tx) => {
          const { key, request } = await authorize(
            tx,
            item.ownerId,
            operation,
            build,
          );
          if (request.state === "reserved" && !request.execution) {
            await tx
              .update(starts)
              .set({ state: "rejected", reason: ready ? "size" : "source" })
              .where(key);
          }
        });
      }).pipe(Effect.ignore),
    { concurrency: 4, discard: true },
  );
});

// Re-read the work list on every pass. Only a matching sequence can claim
// work, so a delayed sweep cannot supersede a stop or another coordinator.
export const reconcileExecutions = Effect.fn("reconcileExecutions")(function* (
  scope: "all" | "cleanupOnly" = "all",
) {
  // A reservation without an issued command can queue again under the
  // original deadline. Never move a guest, a maintenance hold or a disk.
  yield* transaction(async (tx) => {
    await tx.update(starts).set({
      state: "waiting",
      reason: "host",
      nodeId: null,
      nodeRevision: null,
      allocation: null,
    }).where(sql`(${starts.ownerId}, ${starts.requestId}) in (
      select ${starts.ownerId}, ${starts.requestId} from ${starts}
      join ${nodes} on ${nodes.id} = ${starts.nodeId}
      where ${starts.state} = 'reserved' and ${starts.execution} is null
        and ${starts.workload} <> 'maintenance'
        and (${nodes.drainingAt} is not null or ${nodes.revokedAt} is not null)
      for update of ${starts} skip locked
    )`);
  });
  // A withdrawn node can no longer receive a stop or certify cleanup.
  yield* interruptTask("unavailableNodes");
  yield* transaction(closeExpiredGrace);

  // Shutdown time is part of the funded lease. The confirmation window
  // grants no compute. A shorter task, hook or build may use its entire
  // timeout, with cancellation still bounded by that immutable deadline.
  const hardEnd = sql`(${starts.execution}->>'expiresAt')::bigint`;
  const leaseEnd = sql`(${starts.execution}->>'leaseExpiresAt')::bigint`;
  const shutdownMs = sql`case
    when ${starts.workload}='database' then ${limits.databaseStopGraceSeconds * 1000}::bigint
    when ${starts.release} is null then 0
    when ${starts.workload} in ('frontend','backend') then ${limits.serviceStopGraceSeconds * 1000}::bigint
    when ${hardEnd} <= ${leaseEnd} then 0
    when ${starts.workload}='build' then ${limits.buildCancellationGraceSeconds * 1000}::bigint
    else ${taskGraceMs}::bigint end`;
  const expired = sql<boolean>`(least(${hardEnd}, ${leaseEnd}) - (${shutdownMs}) <= ${nowMs}
    or ${starts.execution}->>'production' in ('retiring','timedOut','superseded','rolledBack','failed')
    or (${starts.execution}->>'production' = 'verifying' and
      (${starts.execution}->>'heartbeatAt')::bigint + ${renewalMs}::bigint <= ${nowMs})
    or (${starts.execution}->>'production' = 'checking' and
      least((${starts.execution}->>'readyBy')::bigint,(${starts.execution}->>'issuedAt')::bigint + ${readinessMs}::bigint) <= ${nowMs}))`;
  const heartbeatAge = sql`${nowMs} - (${starts.execution}->>'heartbeatAt')::bigint`;
  const leaseAge = sql`${nowMs} - (${starts.execution}->>'leaseIssuedAt')::bigint`;
  const finalTaskPoll = sql`${starts.execution}->>'taskGrant' is not null
      and (${starts.execution}->>'expiresAt')::bigint <= ${nowMs} + ${heartbeatMs + finalTaskPollMs}::bigint
      and ${heartbeatAge} >= ${finalTaskPollMs}::bigint`;
  // A paid lease can expire while the platform is closed. Still obtain
  // the signed detach so the owner can recover the disk on a smaller plan.
  const currentPlan = sql<string>`(select ${effectivePlan} from "UserAccounts" where "UserAccounts"."ownerId"=${starts.ownerId})`;
  const periodEnded = sql<boolean>`${hardEnd} <= ${nowMs}
    and date_trunc('month', to_timestamp((${starts.execution}->>'issuedAt')::double precision/1000)
        at time zone 'UTC')::date < (${utcMonth})::date`;
  const checkPlan = sql<boolean>`(${starts.release} is not null or ${starts.workload}='database')
    and ${starts.execution}->>'stopRequested' is distinct from 'true'
    and (${currentPlan} <> ${starts.plan} or (${periodEnded}))`;
  const quotaStop = sql<boolean>`(${starts.release} is not null or ${starts.workload}='database')
      and ${starts.execution}->>'stopRequested' is distinct from 'true'
      and date_trunc('month', to_timestamp((${starts.execution}->>'issuedAt')::double precision/1000)
        at time zone 'UTC')::date = (${utcMonth})::date
      and ${computeExhausted}`;
  // A task with a committed result, a lost start/heartbeat, or withdrawn
  // authority needs a fenced stop. Never retry the guest entry point.
  const taskStop = sql<boolean>`${starts.execution}->>'taskGrant' is not null
      and ((${starts.execution}->>'taskGraceUntil' is not null and ${starts.execution}->>'stopRequested' is null)
        or ${starts.execution}->>'pending'='false' or
        greatest((${starts.execution}->>'operationAt')::bigint,
          case when ${starts.execution}->>'serviceStop'='true' then
            coalesce((${starts.execution}->>'taskGraceUntil')::bigint,
              (${starts.execution}->>'operationAt')::bigint + ${taskGraceMs}::bigint)
          end) + ${confirmationMs}::bigint <= ${nowMs})
      and (${starts.execution}->>'taskGraceUntil' is not null
        or ${starts.execution}->>'taskOutcome' is not null or ${starts.execution}->>'state'='unknown'
        or ${heartbeatAge} >= ${renewalMs}::bigint or ${!tasksEnabled}
        or ${currentPlan} is null)`;
  const drainStop = sql<boolean>`${nodes.drainingAt} is not null
    and ${starts.execution}->>'stopRequested' is distinct from 'true'`;
  const due = yield* Effect.tryPromise({
    try: () =>
      database
        .select({
          start: starts,
          drainStop,
          expired,
          quotaStop,
          taskStop,
          periodEnded,
          currentPlan,
        })
        .from(starts)
        .innerJoin(nodes, eq(nodes.id, starts.nodeId))
        .where(
          and(
            eq(starts.state, "recovery"),
            isNull(nodes.revokedAt),
            sql`${starts.execution}->>'generation' is not null`,
            scope === "cleanupOnly"
              ? sql`((${drainStop}) or (${quotaStop}) or (${taskStop}) or (${checkPlan}))`
              : sql`((${drainStop}) or (${taskStop}) or (${checkPlan}) or (${starts.execution}->>'automaticStopAt' is null
              and (${expired} or ${quotaStop} or (
                ${starts.execution}->>'state'='running'
                and ${starts.execution}->>'pending'='false'
                and ${heartbeatAge} between 0 and ${renewalMs - 1}::bigint
                and (${heartbeatAge} >= ${heartbeatMs}::bigint or ${leaseAge} >= ${renewalMs}::bigint or (${finalTaskPoll}))
              ))))`,
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  yield* Effect.forEach(
    due,
    ({
      start: item,
      drainStop,
      expired,
      quotaStop,
      taskStop,
      periodEnded,
      currentPlan,
    }) => {
      const stopForPlan =
        !item.execution?.stopRequested &&
        (scope === "cleanupOnly" || !expired) &&
        (periodEnded || incompatibleSize(item, currentPlan));
      if (
        scope === "cleanupOnly" &&
        !drainStop &&
        !stopForPlan &&
        !quotaStop &&
        !taskStop
      )
        return Effect.void;
      return execute(
        item.ownerId,
        {
          action:
            drainStop || stopForPlan || expired || quotaStop || taskStop
              ? "stop"
              : "heartbeat",
          quotaStop,
          planStop: stopForPlan,
          expectedSequence: item.execution!.sequence,
          expectedExecutionId: item.execution!.executionId,
          requestId: item.requestId,
          projectId: item.projectId,
          serviceId: item.serviceId,
          hook: item.workload === "customer-hook-attempt",
        },
        item.workload === "build",
      ).pipe(Effect.ignore);
    },
    { concurrency: 4, discard: true },
  );
});
