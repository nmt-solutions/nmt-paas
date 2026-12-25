import "server-only";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import { isIP, SocketAddress } from "node:net";
import { isDeepStrictEqual } from "node:util";
import review from "../config/postgresql.json";
import { Client } from "pg";
import { database } from "@repo/database";
import { and, desc, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
  UserAccounts,
  WorkloadNodes,
} from "@repo/database/schema";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import {
  admittedEngine,
  confirmedIdleStop,
  PostgresAdmission,
  postgresBackupsEnabled,
  postgresUpgrade,
  UpgradePair,
  type PostgresReview,
} from "./postgres-admission";
import { effectivePlan, lockAccountPlan } from "./account";
import {
  backupView,
  checkTime,
  configureHistory,
  requestBackup,
  sourceOf,
} from "./postgres-backups";
import { checkingBackup, requestRestore } from "./postgres-restore";
import { monitorBackups } from "./postgres-backup-broker";
import type { BackupAttachment } from "./postgres-physical";
import { PostgresActivity } from "./postgres-activity";
import { releaseUpgradeFence, verifyUpgradeFence } from "./postgres-upgrade";
import { resizePostgres, suspendIdlePostgres } from "./bounded-executions";
import { postgresSizes } from "./hardware-profiles";
import { RuntimeEvidence } from "./service-hardware";
import { catalog, postgresIdlePolicy } from "./platform-catalog";
import {
  installStorageGuard,
  mountedPostgresVolume,
  measureStorage,
  verifyStorageGuard,
  type PostgresVolume,
} from "./postgres-storage";
import { lockProject } from "./project-definitions";
import { checkStatus } from "./resource-starts";
import { matchesAssignment } from "./execution-identity";
import { SecretCustody, SecretError } from "./secret-custody";
import {
  SecretRoot,
  postgresPassword,
  currentPostgresAccess,
} from "./scoped-secrets";

const uuid = Schema.String.check(Schema.isUUID());
export const PostgresTarget = Schema.Struct({
  environmentId: uuid,
  requestId: uuid,
  executionId: uuid,
});
export type DatabaseScope = typeof PostgresTarget.Type & {
  ownerId: string;
  projectId: number;
  serviceId: string;
};
export type DatabaseEndpoint = Omit<DatabaseScope, "executionId" | "requestId">;
type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

function denied() {
  return new SecretError({ status: 404 });
}

// Only the private management broker can present the original full start
// grant. Browser actions require the subsequent signed ready observation.
export async function writer(
  tx: Tx,
  target: DatabaseScope | DatabaseEndpoint,
  approval: PostgresReview | string,
  grant?: string | { watch: string },
  allowIdle = false,
  lockOwner = false,
) {
  const { ownerId, projectId, serviceId, environmentId } = target;
  const exact = "requestId" in target ? target : undefined;
  if (!exact && (!allowIdle || grant)) throw denied();
  const project = await lockProject(tx, ownerId, projectId);
  if (project.environmentId !== environmentId) throw denied();
  if (lockOwner) await lockAccountPlan(tx, ownerId);
  // Read current terms without taking the account lock on every connected
  // client's heartbeat. The stop and start claims lock and recheck the plan.
  const [service] = await tx
    .select({ plan: effectivePlan })
    .from(ProjectServices)
    .innerJoin(
      UserAccounts,
      eq(UserAccounts.ownerId, ProjectServices.createdBy),
    )
    .where(
      and(
        eq(ProjectServices.id, serviceId),
        eq(ProjectServices.projectId, projectId),
        eq(ProjectServices.createdBy, ownerId),
        eq(ProjectServices.kind, "database"),
        isNull(ProjectServices.retirement),
      ),
    )
    .for("update", { of: ProjectServices });
  if (!service) throw denied();
  const key = and(
    eq(starts.ownerId, ownerId),
    eq(starts.projectId, projectId),
    eq(starts.environmentId, environmentId),
    eq(starts.serviceId, serviceId),
    eq(starts.workload, "database"),
    exact && !allowIdle ? eq(starts.requestId, exact.requestId) : undefined,
  );
  const [row] = await tx
    .select({
      start: starts,
      now: sql<number>`floor(extract(epoch from clock_timestamp())*1000)`.mapWith(
        Number,
      ),
      ...checkStatus,
      expired: sql<boolean>`least((${starts.execution}->>'expiresAt')::bigint,
    (${starts.execution}->>'leaseExpiresAt')::bigint) <= extract(epoch from clock_timestamp())*1000`,
    })
    .from(starts)
    .where(key)
    .orderBy(desc(starts.createdAt))
    .limit(1)
    .for("update");
  const run = row?.start.execution;
  if (
    !row ||
    (exact && row.start.requestId !== exact.requestId) ||
    !run?.postgres ||
    run.guestChanged ||
    !matchesAssignment(row.start, run) ||
    (typeof approval === "string"
      ? run.postgres.image !== approval
      : !admittedEngine(approval, run.postgres)) ||
    (exact && run.executionId !== exact.executionId) ||
    row.unavailable
  )
    throw denied();
  const sleeping =
    allowIdle &&
    !grant &&
    row.start.state === "released" &&
    confirmedIdleStop(run);
  if (
    !sleeping &&
    (row.start.state !== "recovery" || row.expired || run.stopRequested)
  )
    throw denied();
  if (typeof grant === "object") {
    if (!run.postgresReady || grant.watch !== run.postgresGrant) throw denied();
  } else if (grant) {
    if (
      run.postgresGrant !== grant ||
      run.sequence !== 1 ||
      !run.pending ||
      run.postgresReady
    )
      throw denied();
  } else if (
    !sleeping &&
    (!run.postgresReady ||
      !run.postgresQuota ||
      run.state !== "running" ||
      run.stage !== "ready" ||
      row.expiredCheck)
  ) {
    throw denied();
  }
  const sample = run.postgresStorage;
  const usage =
    sample &&
    sample.observedAt <= row.now + 2000 &&
    row.now - sample.observedAt < 5000
      ? sample
      : undefined;
  const canConnect =
    run.postgresRestore?.state !== "capturing" &&
    (usage?.pressure === "normal" || usage?.pressure === "warning");
  return {
    key: and(key, eq(starts.requestId, row.start.requestId)),
    requestId: row.start.requestId,
    nodeId: row.start.nodeId,
    sleeping,
    run,
    usage,
    canConnect,
    hardware: row.start.hardware,
    plan: service.plan,
    scope: { ownerId, projectId, serviceId, environmentId },
  };
}

function failure() {
  return new SecretError({ status: 503 });
}

function clear(value: Redacted.Redacted<Buffer>) {
  Redacted.value(value).fill(0);
  Redacted.wipeUnsafe(value);
}

const password = Effect.fnUntraced(function* (
  target: DatabaseScope,
  role: "consumer" | "admin",
  grant?: string,
) {
  const approval = yield* PostgresAdmission;
  if (!approval || (role === "admin" && !grant)) return yield* denied();
  const custody = yield* SecretCustody;
  const root = yield* SecretRoot;
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const { scope, run } = await writer(
            tx,
            target,
            approval,
            grant,
            !grant,
          );
          return postgresPassword(
            tx,
            scope,
            run.postgresCredentialVolume ?? run.volumeId,
            role,
            root,
            custody,
            !!grant && run.postgres?.initialize,
            grant ? "Database broker" : "Owner",
          );
        }),
      catch: denied,
    }),
    (value) => Effect.sync(() => clear(value)),
  );
});

export const consumerPassword = Effect.fn("consumerPassword")(function* (
  target: DatabaseScope,
) {
  const value = yield* password(target, "consumer");
  return Response.json(
    { password: Redacted.value(value).toString() },
    {
      headers: { "Cache-Control": "private, no-store" },
    },
  );
});

export function addressKey(value: string) {
  const family = isIP(value);
  if (!family || value.includes("%")) return;
  const address = new SocketAddress({
    address: value,
    family: family === 4 ? "ipv4" : "ipv6",
  }).address;
  if (
    address === "::" ||
    address === "0.0.0.0" ||
    address.startsWith("::ffff:")
  )
    return;
  return address;
}

const version = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const PostgresCommand = Schema.Union([
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("upgrade"),
    submissionId: uuid,
    backupId: uuid,
    upgrade: UpgradePair,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("restore-time"),
    submissionId: uuid,
    instant: Schema.Int,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("restore"),
    submissionId: uuid,
    backupId: uuid,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("check-time"),
    instant: Schema.Int,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("history"),
    version,
    days: Schema.Int,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("snapshot"),
    submissionId: uuid,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("verify"),
    backupId: uuid,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("resize"),
    version,
    choice: Schema.Union([
      Schema.Struct({ cu: Schema.Number }),
      Schema.Struct({
        range: Schema.Struct({ min: Schema.Number, max: Schema.Number }),
      }),
    ]),
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("idle"),
    version,
    seconds: Schema.NullOr(Schema.Int),
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literals(["password", "read"]),
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("disable"),
    version,
  }),
  Schema.Struct({
    ...PostgresTarget.fields,
    action: Schema.Literal("enable"),
    version,
    addresses: Schema.Array(Schema.String.check(Schema.isMaxLength(45))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
  }),
]);

export const postgresAccess = Effect.fn("postgresAccess")(function* (
  target: DatabaseScope,
  input: typeof PostgresCommand.Type,
) {
  const approval = yield* PostgresAdmission;
  if (!approval) return yield* denied();
  const evidence = yield* RuntimeEvidence;
  if (input.action === "resize") {
    yield* resizePostgres(target, input.version, input.choice).pipe(
      Effect.mapError((error) => {
        if (error._tag === "ResizeUnavailable")
          return new SecretError({ status: 409 });
        if (error._tag === "SizeUnavailable")
          return new SecretError({ status: 400 });
        return denied();
      }),
      Effect.uninterruptible,
    );
    return { accepted: true };
  }
  const custody = yield* SecretCustody;
  let change: { version: number; addresses: string[] } | undefined;
  if (input.action === "enable") {
    if (!review.externalDomain) return yield* denied();
    const addresses = new Set<string>();
    for (const value of input.addresses) {
      const address = addressKey(value);
      if (!address) return yield* new SecretError({ status: 400 });
      addresses.add(address);
    }
    change = { version: input.version, addresses: [...addresses] };
  } else if (input.action === "disable") {
    change = { version: input.version, addresses: [] };
  }
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const {
          key,
          scope,
          run,
          hardware,
          usage,
          canConnect,
          plan,
          sleeping,
          nodeId,
        } = await writer(
          tx,
          target,
          approval,
          undefined,
          input.action === "read" || input.action === "disable",
          input.action === "upgrade" ||
            input.action === "restore-time" ||
            input.action === "restore" ||
            input.action === "snapshot" ||
            input.action === "verify" ||
            input.action === "history" ||
            input.action === "check-time",
        );
        const ready = !sleeping && usage?.pressure === "normal";
        const source = sourceOf(target, run.volumeId);
        const upgrade = postgresUpgrade(approval, run.postgres!);
        if (
          input.action === "upgrade" ||
          input.action === "restore" ||
          input.action === "restore-time"
        ) {
          if (!approval.backups || !ready) throw denied();
          if (
            input.action === "upgrade" &&
            !isDeepStrictEqual(upgrade, input.upgrade)
          )
            throw denied();
          await currentPostgresAccess(tx, scope, run, custody);
          return requestRestore(tx, source, plan, run, input);
        }
        if (
          checkingBackup(run) &&
          ["check-time", "history", "verify", "snapshot"].includes(input.action)
        )
          throw new SecretError({ status: 409 });
        if (input.action === "check-time") {
          if (!approval.backups || !ready) throw denied();
          return checkTime(tx, source, plan, input.instant);
        }
        if (input.action === "history") {
          if (!approval.backups || !ready) throw denied();
          return configureHistory(tx, source, plan, input);
        }
        if (input.action === "snapshot" || input.action === "verify") {
          if (!approval.backups || !ready) throw denied();
          return requestBackup(tx, source, plan, input);
        }
        if (!canConnect && input.action === "enable") throw denied();
        const policy = await currentPostgresAccess(
          tx,
          scope,
          run,
          custody,
          change,
        );
        if (!nodeId) throw denied();
        const [host] = await tx
          .select()
          .from(WorkloadNodes)
          .where(
            and(eq(WorkloadNodes.id, nodeId), isNull(WorkloadNodes.revokedAt)),
          );
        if (!host?.enrolledAt) throw denied();
        const prior = run.postgresIdle;
        let idle = {
          version: prior?.version ?? 0,
          ...postgresIdlePolicy(plan, hardware.milliCu, prior?.seconds),
        };
        if (input.action === "idle") {
          if (input.version !== idle.version)
            throw new SecretError({ status: 409 });
          const next = postgresIdlePolicy(
            plan,
            hardware.milliCu,
            input.seconds,
          );
          if (
            !next.canDisable ||
            next.alwaysOn ||
            next.seconds !== input.seconds
          )
            throw new SecretError({ status: 400 });
          idle = { ...next, version: idle.version + 1 };
          await tx
            .update(starts)
            .set({ execution: { ...run, postgresIdle: idle } })
            .where(key);
        }
        return {
          sleeping,
          upgrade: ready && !checkingBackup(run) ? upgrade : undefined,
          backups: approval.backups
            ? await backupView(tx, source, plan, ready && !checkingBackup(run))
            : undefined,
          idle,
          compute: {
            cu: hardware.milliCu / 1000,
            version: run.postgresSizeVersion ?? 0,
            range: run.postgresRange,
            waiting: !!run.postgresLoad,
            sizes: postgresSizes(plan, hardware, evidence, host).map(
              ({ cu, maxima }) => ({ cu, maxima }),
            ),
          },
          ...policy,
          storage: {
            limit: hardware.storageBytes,
            reserve: run.postgres!.protectedBytes,
            usage,
          },
          externalHost: review.externalDomain
            ? `${target.serviceId}.${review.externalDomain}`
            : null,
        };
      }),
    catch: (error) => (error instanceof SecretError ? error : denied()),
  });
});

type Connection = (
  role: "bootstrap" | "admin" | "consumer",
  password?: string,
) => Client;

const connect = Effect.fnUntraced(
  function* (open: () => Client) {
    const client = yield* Effect.acquireRelease(
      Effect.try({ try: open, catch: failure }),
      (client) => Effect.promise(() => client.end().catch(() => undefined)),
    );
    client.on("error", () => {
      /* The query fails closed on a disconnected client. */
    });
    yield* Effect.tryPromise({
      try: () => client.connect(),
      catch: (error) =>
        error instanceof Error && "code" in error && error.code === "57P03"
          ? ("starting" as const)
          : failure(),
    });
    return client;
  },
  // During PITR pg_ctl can report startup while PostgreSQL is still
  // promoting. Reopen only on that transient denial, never an auth error.
  Effect.retry({
    times: 50,
    schedule: Schedule.spaced("100 millis"),
    while: (error) => error === "starting",
  }),
  Effect.mapError(failure),
);

const installPasswords = `
    CREATE FUNCTION pg_temp.install(text,text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      EXECUTE format('ALTER ROLE postgres PASSWORD %L', $1);
      EXECUTE format('ALTER ROLE nmt_consumer PASSWORD %L', $2);
    END $$`;

// Use only the authenticated admin attachment of a fresh, dedicated cluster.
// Bind values so SQL text, history and the management journal contain no keys.
async function prepare(
  client: Client,
  volumeId: string,
  limit: number,
  admin: string,
  consumer: string,
) {
  await client.query(`BEGIN;
    SET LOCAL search_path TO pg_catalog;
    SET LOCAL password_encryption TO 'scram-sha-256';
    SET LOCAL log_statement TO 'none';
    SET LOCAL log_parameter_max_length TO 0;
    SET LOCAL log_parameter_max_length_on_error TO 0;
    REVOKE ALL ON DATABASE postgres FROM PUBLIC;
    REVOKE ALL ON DATABASE template1 FROM PUBLIC;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    CREATE SCHEMA nmt_control;
    CREATE TABLE nmt_control.identity(volume uuid PRIMARY KEY, data_limit bigint NOT NULL);
    CREATE ROLE nmt_consumer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
      NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 24;
    GRANT CONNECT ON DATABASE postgres TO nmt_consumer;
    CREATE SCHEMA app;
    GRANT USAGE, CREATE ON SCHEMA app TO nmt_consumer;
    ALTER ROLE nmt_consumer SET search_path TO app;
${installPasswords}`);
  await client.query("INSERT INTO nmt_control.identity VALUES ($1,$2)", [
    volumeId,
    limit,
  ]);
  await client.query("SELECT pg_temp.install($1,$2)", [admin, consumer]);
  await installStorageGuard(client);
  await client.query("COMMIT");
}

// A successful login alone cannot prove that a wider network is excluded.
// Count every rule except explicit denials, including unparseable entries.
async function verifyAttachments(client: Client) {
  const { rows } = await client.query<{ address: string }>(
    `
    WITH rules AS (
      SELECT address, user_name, database,
        error IS NULL AND type = 'hostssl' AND auth_method = 'scram-sha-256'
        AND netmask IN ('255.255.255.255', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
          AS single_host
      FROM pg_catalog.pg_hba_file_rules
      WHERE error IS NOT NULL OR auth_method IS DISTINCT FROM 'reject'
    )
    SELECT address FROM rules
    WHERE single_host AND user_name = ARRAY['nmt_consumer']
      AND database = ARRAY['postgres']
      AND address <> host(inet_client_addr())
      AND (SELECT count(*) FROM rules) = 2
      AND EXISTS (
        SELECT FROM rules
        WHERE single_host AND user_name = ARRAY['postgres']
          AND database = $1::text[]
          AND address = host(inet_client_addr())
      )`,
    [postgresBackupsEnabled ? ["postgres", "replication"] : ["postgres"]],
  );
  const address = rows[0]?.address;
  if (!address || !addressKey(address)) throw denied();
  return address;
}

// The broker supplies dedicated TLS connections, never customer URLs. It
// must prove both logins against this volume before the guest can serve.
const authorizePostgres = Effect.fn("authorizePostgres")(
  function* (
    command: ExecutionCommand,
    open: Connection,
    volume: PostgresVolume,
    lifetime: Scope.Scope,
  ) {
    const approval = yield* PostgresAdmission;
    if (
      !approval ||
      !command.postgres ||
      command.action !== "start" ||
      command.workload !== "database" ||
      !admittedEngine(approval, command.postgres)
    )
      return yield* denied();
    const engine = command.postgres;
    const grant = yield* Effect.try({
      try: () => buildGrant(command),
      catch: denied,
    });
    const origin = yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const { run } = await writer(tx, command, approval, grant);
          if (
            run.volumeId !== volume.volumeId ||
            run.volumeId !== command.volumeId ||
            (run.postgresOrigin &&
              (!approval.backups ||
                run.postgresStaged !== run.postgresOrigin.selection.digest))
          )
            throw denied();
          return run.postgresOrigin;
        }),
      catch: denied,
    });
    const admin = yield* password(command, "admin", grant);
    const consumer = yield* password(command, "consumer", grant);
    // Only the verified management session outlives initialization. The
    // bootstrap and consumer sessions and both credential buffers do not.
    const management = connect(() =>
      open("admin", Redacted.value(admin).toString()),
    ).pipe(Scope.provide(lifetime));
    const client = command.postgres.initialize
      ? yield* connect(() => open("bootstrap"))
      : yield* management;
    const consumerAddress = yield* Effect.tryPromise({
      try: async () => {
        const tuning = catalog.postgresMinimumTuningCandidate;
        const { rows } = await client.query(
          `SELECT current_user='postgres' AND current_database()='postgres'
        AND current_setting('server_version_num')::int=$15 AND NOT pg_is_in_recovery()
        AND (SELECT oid=5 AND dattablespace=1663 FROM pg_database WHERE datname=current_database())
        AND NOT EXISTS (SELECT FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global'))
        AND current_setting('block_size')='8192'
        AND current_setting('event_triggers')='on'
        AND current_setting('wal_level')=$1
        AND pg_size_bytes(current_setting('min_wal_size'))=$2
        AND pg_size_bytes(current_setting('max_wal_size'))=$3
        AND pg_size_bytes(current_setting('temp_file_limit'))=$4
        AND current_setting('max_parallel_workers_per_gather')::int=$5
        AND ($6::boolean OR (
          current_setting('max_connections')::int=$7
          AND current_setting('reserved_connections')::int=$8
          AND current_setting('superuser_reserved_connections')::int=$9
          AND pg_size_bytes(current_setting('shared_buffers'))=$10
          AND pg_size_bytes(current_setting('work_mem'))=$11
          AND pg_size_bytes(current_setting('maintenance_work_mem'))=$12
          AND pg_size_bytes(current_setting('autovacuum_work_mem'))=$13
          AND current_setting('autovacuum_max_workers')::int=$14))
        AND current_setting('fsync')='on' AND current_setting('full_page_writes')='on'
        AND current_setting('synchronous_commit')='on'
        AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())
        AS verified`,
          [
            tuning.walLevel,
            tuning.minWalBytes,
            tuning.maxWalCheckpointTargetBytes,
            tuning.tempFileLimitBytes,
            tuning.maxParallelWorkersPerGather,
            command.cpuMillicores !== tuning.workloadCpuMillicores,
            tuning.maxConnections,
            tuning.reservedConnections,
            tuning.superuserReservedConnections,
            tuning.sharedBuffersBytes,
            tuning.workMemBytes,
            tuning.maintenanceWorkMemBytes,
            tuning.autovacuumWorkMemBytes,
            tuning.autovacuumMaxWorkers,
            180000 + Number(engine.version.slice(3)),
          ],
        );
        if (!rows[0]?.verified) throw denied();
        const address = await verifyAttachments(client);
        if (origin) {
          if (origin.selection.upgrade) {
            await verifyUpgradeFence(client, origin.selection.submissionId);
          }
          await verifyStorageGuard(client, {
            ...command,
            volumeId: origin.sourceVolumeId,
          });
          const instant = origin.selection.instant;
          if (instant !== undefined) {
            // A missing signal or overridden target must not silently become
            // a successful start at the end of the available WAL.
            const reached = await client.query(
              `SELECT current_setting('recovery_target_time')::timestamptz=$1
              AND current_setting('recovery_target_action')='promote'
              AND current_setting('recovery_target_inclusive')='on'
              AND coalesce(pg_last_xact_replay_timestamp() <= $1,true) AS verified`,
              [new Date(instant).toISOString()],
            );
            if (!reached.rows[0]?.verified) throw denied();
          }
          // Do not trust the archived consumer password or re-enable a
          // revoked envelope. Reinstall the current credentials in private.
          await client.query(`BEGIN;
            SET LOCAL search_path TO pg_catalog;
            SET LOCAL password_encryption TO 'scram-sha-256';
            SET LOCAL log_statement TO 'none';
            SET LOCAL log_parameter_max_length TO 0;
            SET LOCAL log_parameter_max_length_on_error TO 0;
            ${installPasswords}`);
          const marker = await client.query(
            `UPDATE nmt_control.identity SET volume=$1
            WHERE volume=$2 AND data_limit=$3 AND
              (SELECT system_identifier::text FROM pg_control_system())=$4`,
            [
              command.volumeId,
              origin.sourceVolumeId,
              command.storageBytes,
              origin.systemId,
            ],
          );
          if (marker.rowCount !== 1) throw denied();
          await client.query("SELECT pg_temp.install($1,$2)", [
            Redacted.value(admin).toString(),
            Redacted.value(consumer).toString(),
          ]);
          await client.query("COMMIT");
        } else if (command.postgres?.initialize) {
          await prepare(
            client,
            command.volumeId,
            command.storageBytes,
            Redacted.value(admin).toString(),
            Redacted.value(consumer).toString(),
          );
        }
        return address;
      },
      catch: failure,
    });
    // Verify the volume and its guards through the protected login, even
    // when the one-time bootstrap session just installed them.
    const monitor = command.postgres.initialize ? yield* management : client;
    const initial = yield* Effect.tryPromise({
      try: async () => {
        await verifyStorageGuard(monitor, command);
        if (!engine.initialize) {
          await releaseUpgradeFence(monitor);
        }
        return measureStorage(monitor, command, volume);
      },
      catch: failure,
    });
    if (initial.pressure === "suspended") return yield* failure();
    const probe = yield* connect(() =>
      open("consumer", Redacted.value(consumer).toString()),
    );
    const priorSeconds = yield* Effect.tryPromise({
      try: async () => {
        const result = await probe.query(
          `SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user
        AND host(inet_client_addr())=$1
        AND current_setting('event_triggers')='on'
        AND rolname='nmt_consumer' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND rolconnlimit=24 AND has_schema_privilege('app','CREATE')
        AND NOT has_database_privilege('postgres','TEMP')
        AND NOT has_schema_privilege('nmt_control','USAGE')
        AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=pg_roles.oid)
        AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())`,
          [consumerAddress],
        );
        if (result.rowCount !== 1) throw denied();
        return database.transaction(async (tx) => {
          const { key, run } = await writer(tx, command, approval, grant);
          await tx
            .update(starts)
            .set({
              execution: {
                ...run,
                postgresReady: true,
                postgresStorage: initial,
              },
            })
            .where(key);
          return run.postgresIdleElapsed;
        });
      },
      catch: failure,
    });
    // WAL reads and segment switches must never queue ahead of storage
    // pressure checks. Both sessions end with this writer attachment.
    const archive = postgresBackupsEnabled ? yield* management : undefined;
    return { monitor, archive, grant, image: engine.image, priorSeconds };
  },
  Effect.scoped,
  Effect.provide(SecretRoot.layer),
  Effect.provide(SecretCustody.layer),
);

// Keep this scope tied to the private attachment and abort it on detach.
// Expired samples withdraw access even if the broker loses its connection.
export const initializePostgres = Effect.fn("initializePostgres")(function* (
  command: ExecutionCommand,
  open: Connection,
  activity: PostgresActivity,
  volume: PostgresVolume = mountedPostgresVolume(command),
  connection?: BackupAttachment,
) {
  const lifetime = yield* Effect.scope;
  const { monitor, archive, grant, image, priorSeconds } =
    yield* authorizePostgres(command, open, volume, lifetime);
  if (postgresBackupsEnabled) {
    if (!connection || !archive) return yield* failure();
    yield* Effect.forkScoped(
      monitorBackups({
        source: sourceOf(command, command.volumeId),
        image,
        grant,
        monitor: archive,
        connection,
      }),
    );
  }
  const refresh = Effect.tryPromise({
    try: async () => {
      const storage = await measureStorage(monitor, command, volume);
      const elapsed = await activity.idleSeconds(monitor, priorSeconds);
      return database.transaction(async (tx) => {
        const { key, run, hardware, plan } = await writer(tx, command, image, {
          watch: grant,
        });
        const { seconds } = postgresIdlePolicy(
          plan,
          hardware.milliCu,
          run.postgresIdle?.seconds,
        );
        const load = activity.load(
          run,
          hardware.milliCu / 1000,
          storage.pressure === "normal" && (!seconds || elapsed < seconds),
        );
        await tx
          .update(starts)
          .set({
            execution: {
              ...run,
              postgresStorage: storage,
              postgresLoad: load,
              postgresIdleElapsed: load === "down" ? elapsed : undefined,
            },
          })
          .where(key);
        if (storage.pressure === "normal" && seconds && elapsed >= seconds)
          return run.postgresIdle?.version ?? 0;
      });
    },
    catch: (error) => (error instanceof SecretError ? error : failure()),
  }).pipe(
    // Files can disappear between independent reads and a short
    // ownership transaction can conflict. Never retry a denied grant.
    Effect.retry({
      times: 3,
      schedule: Schedule.spaced("100 millis"),
      while: (error) => error.status === 503,
    }),
    Effect.timeout("4 seconds"),
  );
  return Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep("500 millis");
      const version = yield* refresh;
      // Resume after a lost claim only once a fresh observation confirms
      // this attachment still owns a writer with no stop in progress.
      activity.resume();
      if (version === undefined) return;
      yield* suspendIdlePostgres(command, {
        grant,
        version,
        confirm: (seconds) => activity.pauseIfIdle(monitor, seconds),
      }).pipe(Effect.ignore);
    }),
  );
});
