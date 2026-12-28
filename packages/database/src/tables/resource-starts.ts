import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { Projects, ProjectServices, type ServiceHardware } from "./project";
import { WorkloadNodes } from "./workload-nodes";
import { UserAccounts } from "./account";

export type PhysicalReservation = {
  cpuMillicores: number;
  memoryBytes: number;
  dataBytes: number;
  scratchBytes: number;
  imageBytes: number;
  cacheBytes: number;
  filesystemBytes: number;
  protectedBytes: number;
};

export type PostgresRange = { min: number; max: number };

export type PostgresEngine = { version: string; image: string };
export type PostgresUpgrade = { from: PostgresEngine; to: PostgresEngine };

export type PostgresRestore = {
  upgrade?: PostgresUpgrade;
  reviewedBackupId?: string;
  submissionId: string;
  backupId: string;
  instant?: number;
  createdAt: number;
  digest: string;
  systemId?: string;
  state:
    | "checking"
    | "capturing"
    | "unlogged"
    | "unavailable"
    | "capacity"
    | "key"
    | "fencing";
};

export type PostgresOrigin = {
  sourceRequestId: string;
  sourceExecutionId: string;
  sourceVolumeId: string;
  selection: PostgresRestore;
  systemId: string;
};

export type Execution = {
  postgresDeletion?: {
    attempt: string;
    revision: string;
    remaining: string;
    state: "pending" | "retry" | "deleted";
  };
  postgresDataRemoved?: boolean;
  postgresRecoveryOf?: string;
  postgresRestore?: PostgresRestore;
  postgresOrigin?: PostgresOrigin;
  postgresStaged?: string;
  postgresRestored?: boolean;
  // Bind subsequent starts to the same independently revocable credentials.
  postgresCredentialVolume?: string;
  postgres?: PostgresEngine & {
    initialize: boolean;
    protectedBytes: number;
  };
  postgresGrant?: string;
  postgresReady?: boolean;
  postgresStopReason?:
    | "resize"
    | "restore"
    | "idle"
    | "manual"
    | "administrative"
    | "retirement"
    | "lease"
    | "quota"
    | "pressure";
  postgresWakeFrom?: string;
  postgresResize?: { hardware: ServiceHardware; range?: PostgresRange };
  postgresSizeVersion?: number;
  postgresRange?: PostgresRange;
  postgresLoad?: "up" | "down";
  postgresIdleElapsed?: number;
  postgresReplacing?: boolean;
  postgresIdle?: {
    preferredSeconds?: number | null;
    version: number;
    seconds: number | null;
    minimum: number;
    canDisable: boolean;
    alwaysOn: boolean;
  };
  postgresQuota?: { projectBytes: number; volumeBytes: number };
  postgresStorage?: {
    pressure: "normal" | "warning" | "suspended";
    dataBytes: number;
    protectedBytes: number;
    observedAt: number;
  };
  // Bound to the immutable grant before dispatch. Renewals and stops
  // change the operation and lease, never the identity of a cleanup target.
  issuedIdentity?: string;
  issuedNodeId?: string;
  guestChanged?: boolean;
  // A resize stops this writer before starting its successor. The hold
  // covers both sizes without changing the limits signed for this guest.
  resizeHold?: { milliCu: number; allocation: PhysicalReservation };
  readyBy?: number;
  production?:
    | "checking"
    | "verifying"
    | "serving"
    | "standby"
    | "retiring"
    | "failed"
    | "timedOut"
    | "rolledBack"
    | "superseded"
    | "cancelled";
  buildGrant?: string;
  taskGrant?: string;
  guestInputsIssued?: boolean;
  taskGraceUntil?: number;
  taskStopUnconfirmed?: boolean;
  taskVerifier?: string;
  taskLog?: string | { skipped: "log" | "data" };
  taskOutcome?: "succeeded" | "failed" | "interrupted" | "checkpointed";
  stage?: "solving" | "exporting" | "publishing" | "starting" | "ready";
  publication?: {
    image: string;
    bytes: number;
    unpacked: number;
    signature: string;
  };
  generation: number;
  sequence: number;
  leaseIssuedAt: number;
  leaseExpiresAt: number;
  heartbeatAt?: number;
  operationAt: number;
  serviceStop?: boolean;
  pending: boolean;
  stopRequested?: boolean;
  automaticStopAt?: number;
  quotaStop?: boolean;
  recoveryOperator?: string;
  confirmedAt?: number;
  runningMs?: number;
  retainedVolumeId?: string;
  cleanupReceipt?: { report: string; signature: string };
  executionId: string;
  volumeId: string;
  operationId: string;
  expiresAt: number;
  issuedAt: number;
  state: "unknown" | "running" | "stopped" | "failed";
  bootId?: string;
  credentialId?: string;
};

export type HookPolicy = {
  retry?: { safe: true; maxAdditionalAttempts: number };
};

export type TaskRegistration = {
  rootDirectory: string;
  maxPayloadBytes: number;
  maxResultBytes: number;
  maxCheckpointBytes: number;
  tasks: {
    id: string;
    module: string;
    exportName: string;
    hardware: ServiceHardware;
    serialization: "json";
    timeoutSeconds: number;
    retries: 0 | { safe: true; maxAdditionalAttempts: number };
    onFailure?: HookPolicy;
    onCancel?: HookPolicy;
  }[];
};

export type ApiChange = {
  serviceId: string;
  name: string;
  releaseId: string;
  commit: string;
  rollback: boolean;
};

export type SourceRelease = {
  // Every publication of the same service digest is fenced together.
  // Keep the signed evidence intact, even after removal.
  imageCleanup?: {
    operatorId: string;
    revision: string;
    attempt: string;
    state: "pending" | "failed" | "uncertain" | "removed";
    versionId?: number;
    updatedAt: string;
  };
  resume?: {
    resize?: boolean;
    operationId: string;
    requestId: string;
    generation: number;
    volumeId: string;
    nodeId: string;
  };
  replaces?: string;
  slot?: "a" | "b";
  push?: { delivery: string; digest: string; previousSelection: string };
  supersededBy?: string;
  // Explicitly linked API versions on a published job. A force decision
  // belongs to the new request and never acknowledges an existing hold.
  // A declared API may still be awaiting its first production release.
  apiDependencies?: Record<string, string | null>;
  compatibilityHold?: {
    id: string;
    dependencies: Record<string, string | null>;
    externalChange?: string;
    apiChange?: ApiChange;
    jobRelease?: { releaseId: string; version: number };
  };
  compatibilityReview?: {
    holdId: string;
    dependencies: Record<string, string | null>;
    reviewedAt: string;
  };
  apply?: {
    decision: "apply" | "acknowledge" | "force";
    review: string;
    warnings: string[];
  };
  provenance?: {
    registration?: TaskRegistration;
    taskProblem?: string;
    node?: { version: string; digest: string };
    repository: string;
    branch: string;
    // The selected guest port stays in management during the offline build.
    port?: number;
    archive?: string;
    outcome:
      | "selected"
      | "staged"
      | "building"
      | "dependencies"
      | "runtime"
      | "runtimeUnsafe"
      | "source"
      | "access"
      | "secret"
      | "invalid"
      | "image"
      | "publishing"
      | "unconfirmed"
      | "published"
      | "failed";
    upload?: { image: string; bytes: number };
    receipt?: Execution["publication"];
  };
  buildInputs?: { id: string; version: number }[];
  id: string;
  buildOnly: boolean;
  repoId: number;
  commit: string;
  sourceDigest: string;
  installationId: number;
  archiveLimit: number;
  unpackedLimit: number;
  image?: string;
  port?: number;
};

export const ResourceStarts = pgTable(
  "ResourceStarts",
  {
    ownerId: text()
      .notNull()
      .references(() => UserAccounts.ownerId),
    requestId: uuid().notNull(),
    projectId: integer()
      .notNull()
      .references(() => Projects.id),
    environmentId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    workload: text({
      enum: [
        "frontend",
        "backend",
        "database",
        "task-attempt",
        "customer-hook-attempt",
        "build",
        "maintenance",
      ],
    }).notNull(),
    hardware: jsonb().$type<ServiceHardware>().notNull(),
    state: text({
      enum: [
        "queued",
        "waiting",
        "reserved",
        "expired",
        "released",
        "rejected",
        "recovery",
      ],
    }).notNull(),
    reason: text({
      enum: ["account", "host", "allowance", "size", "source", "storage"],
    }),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    deadline: timestamp({ withTimezone: true }).notNull(),
    plan: text().notNull(),
    nodeId: uuid().references(() => WorkloadNodes.id),
    execution: jsonb().$type<Execution>(),
    release: jsonb().$type<SourceRelease>(),
    nodeRevision: integer(),
    allocation: jsonb().$type<PhysicalReservation>(),
  },
  (start) => [
    primaryKey({ columns: [start.ownerId, start.requestId] }),
    uniqueIndex("unique_execution").on(
      sql`(${start.execution}->>'executionId')`,
    ),
    uniqueIndex("active_volume")
      .on(sql`(${start.execution}->>'volumeId')`)
      .where(sql`${start.state} = 'recovery'`),
    uniqueIndex("unique_boot").on(sql`(${start.execution}->>'bootId')`),
    uniqueIndex("unique_guest_credential").on(
      sql`(${start.execution}->>'credentialId')`,
    ),
    check(
      "execution_hold",
      sql`${start.execution} is null or (
      (${start.state} = 'recovery' and ${start.execution}->>'state' in ('unknown','running')) or
      (${start.state} = 'released' and ${start.execution}->>'state' in ('stopped','failed'))
    )`,
    ),
    index("start_history").on(start.serviceId, start.workload, start.createdAt),
    index("pending_starts")
      .on(start.deadline)
      .where(sql`${start.state} = 'waiting'`),
    index("node_reservations")
      .on(start.nodeId)
      .where(sql`${start.state} in ('reserved','recovery')`),
    uniqueIndex("active_start")
      .on(
        start.serviceId,
        start.workload,
        sql`(coalesce(${start.release}->>'slot','a'))`,
      )
      .where(sql`${start.state} in ('waiting','reserved','recovery')`),
    uniqueIndex("serving_release")
      .on(start.serviceId)
      .where(
        sql`${start.state} = 'recovery' and ${start.execution}->>'production' in ('serving','verifying')`,
      ),
    check(
      "production_slot",
      sql`${start.release}->>'slot' is null or (
      ${start.workload} in ('frontend','backend') and ${start.release}->>'slot' in ('a','b')
      and ${start.release}->>'image' is not null
    )`,
    ),
    uniqueIndex("queued_push")
      .on(start.serviceId)
      .where(sql`${start.state} = 'queued'`),
    check(
      "unissued_push",
      sql`${start.state} <> 'queued' or (
        ${start.workload} = 'build' and ${start.release}->'push' is not null and
        ${start.execution} is null and ${start.nodeId} is null and ${start.allocation} is null
      )`,
    ),
    check(
      "start_state",
      sql`${start.state} in ('queued','waiting','reserved','expired','released','rejected','recovery')`,
    ),
    check(
      "start_workload",
      sql`${start.workload} in ('frontend','backend','database','task-attempt','customer-hook-attempt','build','maintenance')`,
    ),
    check("start_plan", sql`${start.plan} in ('Free','Starter','Pro')`),
    check(
      "reserved_hardware",
      sql`${start.state} not in ('reserved','recovery') or
      (${start.nodeId} is not null and ${start.nodeRevision} is not null and ${start.allocation} is not null)`,
    ),
  ],
);

// Keep the executable identity separate from mutable build status, dependency
// holds and the service's current consumer and hardware preferences.
export type JobImplementation = {
  repoId: number;
  installationId: number;
  repository: string;
  branch: string;
  commit: string;
  sourceDigest: string;
  archive: string;
  image: string;
  settingsScope: string;
  registration: TaskRegistration;
};

export const JobReleases = pgTable(
  "JobReleases",
  {
    ownerId: text().notNull(),
    releaseId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    version: integer().notNull(),
    implementation: jsonb().$type<JobImplementation>().notNull(),
  },
  (release) => [
    primaryKey({ columns: [release.ownerId, release.releaseId] }),
    foreignKey({
      columns: [release.ownerId, release.releaseId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }).onDelete("cascade"),
    uniqueIndex("job_service_version").on(release.serviceId, release.version),
    check("job_version_positive", sql`${release.version} > 0`),
  ],
);

// One email per successful publication, even when many runs share a pin.
// Resolve the owner's current mailbox at delivery. No task data is needed.
export const JobReviewEmailOutbox = pgTable(
  "JobReviewEmailOutbox",
  {
    ownerId: text().notNull(),
    releaseId: uuid().notNull(),
    heldReleaseIds: uuid().array().notNull(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (email) => [
    primaryKey({ columns: [email.ownerId, email.releaseId] }),
    foreignKey({
      columns: [email.ownerId, email.releaseId],
      foreignColumns: [JobReleases.ownerId, JobReleases.releaseId],
    }).onDelete("cascade"),
    check(
      "job_review_older_releases",
      sql`cardinality(${email.heldReleaseIds}) > 0 and ${email.releaseId} <> all(${email.heldReleaseIds})`,
    ),
  ],
);

// A backend can return to the same release many times. The candidate's
// runtime request identifies both the cutover and any matching rollback.
export const ApiReviewEmailOutbox = pgTable(
  "ApiReviewEmailOutbox",
  {
    ownerId: text().notNull(),
    requestId: uuid().notNull(),
    transition: text({ enum: ["cutover", "rollback"] }).notNull(),
    releaseId: uuid().notNull(),
    heldReleaseIds: uuid().array().notNull(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (email) => [
    primaryKey({ columns: [email.ownerId, email.requestId, email.transition] }),
    foreignKey({
      columns: [email.ownerId, email.requestId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }).onDelete("cascade"),
    check(
      "api_review_transition",
      sql`${email.transition} in ('cutover', 'rollback') and cardinality(${email.heldReleaseIds}) > 0`,
    ),
  ],
);

export type TaskOrigin =
  | { kind: "console" }
  | { kind: "submission"; consumerId: string }
  | { kind: "schedule"; scheduleId: string };

// A pin is part of the caller's transaction. It has no queue state or
// execution authority. Retain referenced releases across later publications.
export const TaskReleasePins = pgTable(
  "TaskReleasePins",
  {
    ownerId: text().notNull(),
    runId: uuid().notNull(),
    releaseId: uuid().notNull(),
    taskId: text().notNull(),
    origin: jsonb().$type<TaskOrigin>().notNull(),
    // Null predates dependency snapshots. A later review cannot reconstruct
    // the production version that was linked when this run was accepted.
    apiAtAcceptance: jsonb().$type<
      | { linked: false }
      | {
          linked: true;
          backendId: string;
          name: string;
          releaseId: string | null;
          commit?: string;
        }
    >(),
    hardware: jsonb().$type<ServiceHardware>().notNull(),
    hookHardware: jsonb().$type<ServiceHardware>(),
  },
  (pin) => [
    primaryKey({ columns: [pin.ownerId, pin.runId] }),
    foreignKey({
      columns: [pin.ownerId, pin.releaseId],
      foreignColumns: [JobReleases.ownerId, JobReleases.releaseId],
    }),
    index("pins_by_job_release").on(pin.ownerId, pin.releaseId),
  ],
);

// The target is an immutable execution request. The owner operation survives
// subsequent node commands and a restart has only one successor.
export const ServiceOperations = pgTable(
  "ServiceOperations",
  {
    ownerId: text().notNull(),
    operationId: uuid().notNull(),
    serviceId: uuid()
      .notNull()
      .references(() => ProjectServices.id),
    version: integer().notNull(),
    targetRequestId: uuid().notNull(),
    generation: integer().notNull(),
    action: text({ enum: ["start", "stop", "restart", "resize"] }).notNull(),
    resizeHardware: jsonb().$type<ServiceHardware>(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (item) => [
    primaryKey({ columns: [item.ownerId, item.operationId] }),
    foreignKey({
      columns: [item.ownerId, item.targetRequestId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }),
    uniqueIndex("service_operation_version").on(item.serviceId, item.version),
    check(
      "service_operation_action",
      sql`${item.action} = 'start'
        or (${item.action} in ('stop','restart') and ${item.resizeHardware} is null)
        or (${item.action} = 'resize' and ${item.resizeHardware} is not null)`,
    ),
    check(
      "service_operation_generation",
      sql`${item.version} > 0 and ${item.generation} > 0`,
    ),
  ],
);

// Operator inventory, independent of the lifecycle of a project. An owner
// is required for retained customer data. Infrastructure has no customer.
export const NodeOccupancy = pgTable(
  "NodeOccupancy",
  {
    id: uuid().primaryKey().defaultRandom(),
    nodeId: uuid()
      .notNull()
      .references(() => WorkloadNodes.id),
    ownerId: text().references(() => UserAccounts.ownerId),
    freePool: boolean().notNull().default(false),
    cpuMillicores: integer().notNull().default(0),
    memoryBytes: bigint({ mode: "number" }).notNull().default(0),
    dataBytes: bigint({ mode: "number" }).notNull().default(0),
    systemBytes: bigint({ mode: "number" }).notNull().default(0),
    cacheBytes: bigint({ mode: "number" }).notNull().default(0),
  },
  (item) => [
    index("occupancy_by_node").on(item.nodeId),
    index("occupancy_by_owner").on(item.ownerId),
    check(
      "occupied_capacity",
      sql`${item.cpuMillicores} >= 0 and ${item.memoryBytes} >= 0 and
    ${item.dataBytes} >= 0 and ${item.systemBytes} >= 0 and ${item.cacheBytes} >= 0`,
    ),
    check(
      "retained_owner",
      sql`${item.ownerId} is not null or (${item.dataBytes} = 0 and not ${item.freePool})`,
    ),
  ],
);
