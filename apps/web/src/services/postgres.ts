import "server-only";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import { isIP, SocketAddress } from "node:net";
import review from "../config/postgresql.json";
import { Client } from "pg";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
} from "@repo/database/schema";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { PostgresAdmission } from "./postgres-admission";
import { catalog } from "./platform-catalog";
import {
  installStorageGuard,
  mountedPostgresVolume,
  measureStorage,
  type PostgresVolume,
} from "./postgres-storage";
import { lockProject } from "./project-definitions";
import { checkStatus } from "./resource-starts";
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
type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

function denied() {
  return new SecretError({ status: 404 });
}

// Only the private management broker can present the original full start
// grant. Browser actions require the subsequent signed ready observation.
export async function writer(
  tx: Tx,
  target: DatabaseScope,
  image: string,
  grant?: string | { watch: string },
) {
  const {
    ownerId,
    projectId,
    serviceId,
    environmentId,
    requestId,
    executionId,
  } = target;
  const project = await lockProject(tx, ownerId, projectId);
  if (project.environmentId !== environmentId) throw denied();
  const [service] = await tx
    .select({ id: ProjectServices.id })
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, serviceId),
        eq(ProjectServices.projectId, projectId),
        eq(ProjectServices.createdBy, ownerId),
        eq(ProjectServices.kind, "database"),
        isNull(ProjectServices.retirement),
      ),
    )
    .for("update");
  if (!service) throw denied();
  const key = and(
    eq(starts.ownerId, ownerId),
    eq(starts.projectId, projectId),
    eq(starts.environmentId, environmentId),
    eq(starts.serviceId, serviceId),
    eq(starts.workload, "database"),
    eq(starts.requestId, requestId),
    eq(starts.state, "recovery"),
  );
  const [row] = await tx
    .select({
      run: starts.execution,
      hardware: starts.hardware,
      now: sql<number>`floor(extract(epoch from clock_timestamp())*1000)`.mapWith(
        Number,
      ),
      ...checkStatus,
      expired: sql<boolean>`least((${starts.execution}->>'expiresAt')::bigint,
    (${starts.execution}->>'leaseExpiresAt')::bigint) <= extract(epoch from clock_timestamp())*1000`,
    })
    .from(starts)
    .where(key)
    .for("update");
  const run = row?.run;
  if (
    !row ||
    !run?.postgres ||
    run.postgres.image !== image ||
    run.executionId !== executionId ||
    row.unavailable ||
    row.expired ||
    run.stopRequested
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
    !run.postgresReady ||
    !run.postgresQuota ||
    run.state !== "running" ||
    run.stage !== "ready" ||
    row.expiredCheck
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
    usage?.pressure === "normal" || usage?.pressure === "warning";
  return {
    key,
    run,
    usage,
    canConnect,
    hardware: row.hardware,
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
            approval.image,
            grant,
          );
          return postgresPassword(
            tx,
            scope,
            run.volumeId,
            role,
            root,
            custody,
            !!grant && run.postgres?.initialize,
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
        const { scope, run, hardware, usage, canConnect } = await writer(
          tx,
          target,
          approval.image,
        );
        if (!canConnect && input.action === "enable") throw denied();
        const policy = await currentPostgresAccess(
          tx,
          scope,
          run,
          custody,
          change,
        );
        return {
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

const connect = Effect.fnUntraced(function* (open: () => Client) {
  const client = yield* Effect.acquireRelease(
    Effect.try({ try: open, catch: failure }),
    (client) => Effect.promise(() => client.end().catch(() => undefined)),
  );
  client.on("error", () => {
    /* The query fails closed on a disconnected client. */
  });
  yield* Effect.tryPromise({ try: () => client.connect(), catch: failure });
  return client;
});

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
    CREATE FUNCTION pg_temp.install(text,text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      EXECUTE format('ALTER ROLE postgres PASSWORD %L', $1);
      EXECUTE format('ALTER ROLE nmt_consumer PASSWORD %L', $2);
    END $$`);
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
  const { rows } = await client.query<{ address: string }>(`
    WITH rules AS (
      SELECT address, user_name,
        error IS NULL AND type = 'hostssl' AND auth_method = 'scram-sha-256'
        AND database = ARRAY['postgres']
        AND netmask IN ('255.255.255.255', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
          AS single_host
      FROM pg_catalog.pg_hba_file_rules
      WHERE error IS NOT NULL OR auth_method IS DISTINCT FROM 'reject'
    )
    SELECT address FROM rules
    WHERE single_host AND user_name = ARRAY['nmt_consumer']
      AND address <> host(inet_client_addr())
      AND (SELECT count(*) FROM rules) = 2
      AND EXISTS (
        SELECT FROM rules
        WHERE single_host AND user_name = ARRAY['postgres']
          AND address = host(inet_client_addr())
      )`);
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
      command.postgres.image !== approval.image
    )
      return yield* denied();
    const grant = yield* Effect.try({
      try: () => buildGrant(command),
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
        AND current_setting('server_version_num')='180006' AND NOT pg_is_in_recovery()
        AND (SELECT oid=5 AND dattablespace=1663 FROM pg_database WHERE datname=current_database())
        AND NOT EXISTS (SELECT FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global'))
        AND current_setting('block_size')='8192'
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
          ],
        );
        if (!rows[0]?.verified) throw denied();
        const address = await verifyAttachments(client);
        if (command.postgres?.initialize) {
          await prepare(
            client,
            command.volumeId,
            command.storageBytes,
            Redacted.value(admin).toString(),
            Redacted.value(consumer).toString(),
          );
        }
        const marker = await client.query(
          "SELECT 1 FROM nmt_control.identity WHERE volume=$1 AND data_limit=$2",
          [command.volumeId, command.storageBytes],
        );
        if (marker.rowCount !== 1) throw denied();
        return address;
      },
      catch: failure,
    });
    let monitor = client;
    if (command.postgres.initialize) {
      // Prove that the protected credential replaced the one-time bootstrap.
      const verified = yield* management;
      monitor = verified;
      yield* Effect.tryPromise({
        try: async () => {
          const marker = await verified.query(
            "SELECT 1 FROM nmt_control.identity WHERE volume=$1",
            [command.volumeId],
          );
          if (marker.rowCount !== 1) throw denied();
        },
        catch: failure,
      });
    }
    const initial = yield* Effect.tryPromise({
      try: () => measureStorage(monitor, command, volume),
      catch: failure,
    });
    if (initial.pressure === "suspended") return yield* failure();
    const probe = yield* connect(() =>
      open("consumer", Redacted.value(consumer).toString()),
    );
    yield* Effect.tryPromise({
      try: async () => {
        const result = await probe.query(
          `SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user
        AND host(inet_client_addr())=$1
        AND rolname='nmt_consumer' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND rolconnlimit=24 AND has_schema_privilege('app','CREATE')
        AND NOT has_database_privilege('postgres','TEMP')
        AND NOT has_schema_privilege('nmt_control','USAGE')
        AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=pg_roles.oid)
        AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())`,
          [consumerAddress],
        );
        if (result.rowCount !== 1) throw denied();
        await database.transaction(async (tx) => {
          const { key, run } = await writer(tx, command, approval.image, grant);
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
        });
      },
      catch: failure,
    });
    return { monitor, grant, image: approval.image };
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
  volume: PostgresVolume = mountedPostgresVolume(command),
) {
  const lifetime = yield* Effect.scope;
  const { monitor, grant, image } = yield* authorizePostgres(
    command,
    open,
    volume,
    lifetime,
  );
  const refresh = Effect.tryPromise({
    try: async () => {
      const storage = await measureStorage(monitor, command, volume);
      await database.transaction(async (tx) => {
        const { key, run } = await writer(tx, command, image, { watch: grant });
        await tx
          .update(starts)
          .set({ execution: { ...run, postgresStorage: storage } })
          .where(key);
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
    Effect.sleep("500 millis").pipe(Effect.andThen(refresh)),
  );
});
