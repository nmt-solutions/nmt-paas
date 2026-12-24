import { once } from "node:events";
import {
  appendFile,
  writeFile,
  readdir,
  stat,
  readFile,
  rm,
} from "node:fs/promises";
import { createSecureContext } from "node:tls";
import { createConnection, createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import * as Effect from "effect/Effect";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { spawn } from "node:child_process";
import { toolEnvironment } from "../../src/services/postgres-physical";

if (!/[\\/]\.console-e2e-[^\\/]+[\\/]web$/.test(process.cwd()))
  throw new Error("Expected disposable console");
const services = (file: string) =>
  pathToFileURL(resolve("src/services/" + file + ".ts")).href;
const db: typeof import("../../src/services/postgres") = await import(
  services("postgres")
);
const network: typeof import("../../src/services/postgres-gateway") =
  await import(services("postgres-gateway"));
const {
  PostgresActivity,
}: typeof import("../../src/services/postgres-activity") = await import(
  services("postgres-activity")
);

process.on("disconnect", () => process.exit(0));

// The fixture shares its host filesystem. Count only its cluster, even
// when other test workers use the same disk. No mounted quota is implied.
async function clusterBytes(data: string) {
  const entries = await readdir(data, { recursive: true, withFileTypes: true });
  const files = entries.filter((item) => item.isFile());
  const sizes = await Promise.all(
    files.map(async (file) => {
      try {
        return (await stat(resolve(file.parentPath, file.name))).size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
        throw error;
      }
    }),
  );
  return sizes.reduce((sum, value) => sum + value, 0);
}

let lifetime: AbortController | undefined;
let maintenance: Client | undefined;
let offset = 0;
type Attachment = Parameters<typeof network.postgresGateway>[0];
let current: ReturnType<Attachment["current"]>;
let ports: Record<string, number> | undefined;
let endpoint = new AbortController();
let endpointVolume: string | undefined;
const detached = new Map<string, ExecutionCommand>();
const receipts = new Map<
  string,
  { volumeId: string; grant: string; revision: string }
>();

async function reconcileDetached() {
  if (!detached.size) return;
  const {
    processPostgresDeletion,
  }: typeof import("../../src/services/postgres-retirement-broker") =
    await import(services("postgres-retirement-broker"));
  for (const writer of detached.values()) {
    const root = resolve("volumes");
    const path = resolve(root, writer.volumeId);
    const checkDetached = () => {
      if (
        dirname(path) !== root ||
        detached.get(writer.volumeId) !== writer ||
        (current && endpointVolume === writer.volumeId)
      )
        throw new Error("Wrong detached fixture");
    };
    await Effect.runPromiseExit(
      processPostgresDeletion({
        writer,
        async verify() {
          checkDetached();
          if (!(await stat(path)).isDirectory())
            throw new Error("Missing fixture disk");
        },
        async remove(target) {
          checkDetached();
          if (
            target.volumeId !== writer.volumeId ||
            target.grant !== buildGrant(writer)
          )
            throw new Error("Wrong detached fixture");
          const prior = receipts.get(target.volumeId);
          if (prior) return prior;
          await rm(path, { recursive: true });
          receipts.set(target.volumeId, target);
          return target;
        },
      }),
    );
  }
}

async function sweep() {
  await reconcileDetached();
  setTimeout(() => void sweep(), 500).unref();
}
void sweep();
let recoverRows:
  | ((
      backupId: string | number,
      password: string,
      port: number,
    ) => Promise<number[]>)
  | undefined;

// Only this disposable test process may start a second, isolated reader.
// The recovered settings and credentials never replace the live writer.
async function readRecovered(
  data: string,
  port: number,
  password: string,
  ca: string,
  serviceId: string,
) {
  async function control(...args: string[]) {
    const processHandle = spawn("pg_ctl", ["-D", data, "-w", ...args], {
      windowsHide: true,
      timeout: 20_000,
      stdio: "ignore",
      env: {
        ...toolEnvironment(process.env),
        TEMP: data,
        HOME: data,
      },
    });
    const [code] = await once(processHandle, "exit");
    if (code !== 0) throw new Error("Disposable recovery failed");
  }
  const reader = () =>
    new Client({
      host: "127.0.0.1",
      port,
      ssl: { ca, servername: serviceId + ".postgres.internal" },
      database: "postgres",
      user: "nmt_consumer",
      password,
      connectionTimeoutMillis: 3000,
    });
  let client = reader();
  try {
    // Keep the open log outside PGDATA so recovery can fsync every file.
    await control(
      "-l",
      resolve(data, "..", "reader.log"),
      "-o",
      `-h 127.0.0.1 -p ${port} -c ssl=on -c unix_socket_directories= -c default_transaction_read_only=on -c hot_standby=off`,
      "start",
    );
    // pg_ctl can observe "standby" before PITR has finished promoting.
    // Wait only for the transient startup denial, never an auth failure.
    for (let attempt = 0; ; attempt++) {
      try {
        await client.connect();
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "57P03" || attempt >= 50)
          throw error;
        await client.end();
        await new Promise((resolve) => setTimeout(resolve, 100));
        client = reader();
      }
    }
    if (
      (await client.query("SELECT pg_is_in_recovery() AS recovering")).rows[0]
        .recovering
    )
      throw new Error("Recovery target not reached");
    const result = await client.query<{ id: number }>(
      "SELECT id FROM app.records ORDER BY id",
    );
    return result.rows.map((row) => row.id);
  } finally {
    try {
      await client.end();
    } finally {
      await control("-m", "fast", "stop");
    }
  }
}

// Fixed management operations over the fixture's IPC channel only. Never
// disclose administration material to a browser or arbitrary SQL client.
async function recovery(admin: Client, action: string) {
  const wal = async () =>
    Number(
      (await admin.query("SELECT sum(size) AS bytes FROM pg_ls_waldir()"))
        .rows[0].bytes,
    );
  if (action === "retain") {
    await admin.query(
      "SELECT pg_create_physical_replication_slot('pressure',true)",
    );
  } else if (action === "release") {
    await admin.query("SELECT pg_drop_replication_slot('pressure')");
  } else {
    const target = (action === "warn" ? 92 : 111) * 16 * 1024 * 1024;
    for (let i = 0; i < 120 && (await wal()) < target; i++) {
      await admin.query("CHECKPOINT");
      await admin.query("SELECT pg_switch_wal()");
    }
  }
  await admin.query("CHECKPOINT");
  const result = await admin.query("SELECT id FROM app.orders ORDER BY id");
  return { wal: await wal(), rows: result.rows.map((row) => row.id) };
}

async function listenForClients(
  scope: Attachment["target"] & { volumeId: string },
  data: string,
  ca: string,
  sourceId: string,
  previous?: Record<string, number>,
) {
  const attachment: Attachment = {
    target: {
      ownerId: scope.ownerId,
      projectId: scope.projectId,
      serviceId: scope.serviceId,
      environmentId: scope.environmentId,
    },
    volumeId: scope.volumeId,
    ca: Buffer.from(ca),
    context: createSecureContext({
      cert: ca,
      key: await readFile(resolve(data, "server.key")),
    }),
    current: () => current,
    signal: endpoint.signal,
  };
  async function listen(
    port: number,
    peer: Parameters<typeof network.postgresGateway>[1],
  ) {
    const server = createServer(network.postgresGateway(attachment, peer));
    server.listen({
      port,
      host: "127.0.0.1",
      signal: endpoint.signal,
    });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    return address.port;
  }
  const peer = {
    ownerId: scope.ownerId,
    projectId: scope.projectId,
    environmentId: scope.environmentId,
  };
  return {
    private: await listen(previous?.private ?? 0, { ...peer, kind: "owner" }),
    external: await listen(previous?.external ?? 0, "external"),
    service: await listen(previous?.service ?? 0, {
      ...peer,
      kind: "service",
      serviceId: sourceId,
    }),
    unrelated: await listen(previous?.unrelated ?? 0, {
      ...peer,
      kind: "owner",
      ownerId: "user_other",
    }),
  };
}

process.on(
  "message",
  async ({
    scope,
    ports: previous,
    action,
    backupId,
    password,
    seconds,
    data,
    port,
    ca,
    bootstrap,
    id,
    sourceId,
  }: {
    scope: ExecutionCommand;
    ports?: Record<string, number>;
    action?: string;
    backupId?: string | number;
    password?: string;
    seconds?: number;
    data: string;
    port: number;
    ca: string;
    bootstrap: string;
    id: string;
    sourceId: string;
  }) => {
    if (action === "detached") {
      detached.set(scope.volumeId, scope);
      return;
    }
    if (previous) {
      ports = await listenForClients(scope, data, ca, sourceId, previous);
      endpointVolume = scope.volumeId;
      process.send!({ ready: true });
      return;
    }
    if (seconds) {
      // Let the real SQL observation on each side of the clock change finish.
      await new Promise((resolve) => setTimeout(resolve, 1100));
      offset += seconds * 1000;
      await new Promise((resolve) => setTimeout(resolve, 1100));
      process.send!({ id });
      return;
    }
    if (action === "stage-restore") {
      const {
        stagePostgresRestore,
      }: typeof import("../../src/services/postgres-restore-broker") =
        await import(services("postgres-restore-broker"));
      const result = await Effect.runPromiseExit(
        stagePostgresRestore(scope, resolve(".."), {
          volumeId: scope.volumeId,
          data,
          usedBytes: () => clusterBytes(resolve("volumes", scope.volumeId)),
        }),
      );
      process.send!({ id, ready: result._tag === "Success" });
      return;
    }
    if (action === "withdraw-key") {
      // Replace the synthetic delivery in this isolated manager only.
      Object.assign(process.env, { POSTGRES_RECOVERY_KEYS: "{}" });
      process.send!({ id });
      return;
    }
    if (backupId && password) {
      const rows = await recoverRows?.(backupId, password, port).catch(
        () => null,
      );
      process.send!({ id, rows });
      return;
    }
    if (action && maintenance) {
      const status = await recovery(maintenance, action).catch(() => null);
      process.send!({ id, status });
      return;
    }
    detached.delete(scope.volumeId);
    lifetime?.abort();
    lifetime = new AbortController();
    const { signal } = lifetime;
    const controller = lifetime;
    let ready = false;
    const program = Effect.gen(function* () {
      const activity = new PostgresActivity(() => performance.now() + offset);
      const connection = {
        scratch: resolve(".."),
        address: "::1",
        port,
        caFile: resolve(data, "server.crt"),
      };
      const monitor = yield* db.initializePostgres(
        scope,
        (role, password) => {
          const client = new Client({
            host: role === "consumer" ? "127.0.0.1" : "::1",
            port,
            ssl: { ca, servername: `${scope.serviceId}.postgres.internal` },
            database: "postgres",
            user: role === "consumer" ? "nmt_consumer" : "postgres",
            password: password ?? bootstrap,
            connectionTimeoutMillis: 3000,
          });
          if (role === "admin") maintenance = client;
          return client;
        },
        activity,
        { volumeId: scope.volumeId, usedBytes: () => clusterBytes(data) },
        connection,
      );
      yield* Effect.tryPromise(async () => {
        recoverRows = async (backupId, password, recoveryPort) => {
          const {
            inspectPostgresBackup,
          }: typeof import("../../src/services/postgres-backup-broker") =
            await import(services("postgres-backup-broker"));
          const attachment = {
            source: scope,
            image: scope.postgres!.image,
            grant: buildGrant(scope),
            monitor: maintenance!,
            connection,
          };
          if (typeof backupId === "number") {
            const {
              inspectPostgresTime,
            }: typeof import("../../src/services/postgres-history-broker") =
              await import(services("postgres-history-broker"));
            return inspectPostgresTime(
              attachment,
              backupId,
              signal,
              async (path) => {
                // PostgreSQL must reach the requested time or startup fails.
                // All required segments are already staged in the copy's pg_wal.
                await appendFile(
                  resolve(path, "postgresql.auto.conf"),
                  `
restore_command = 'exit 1'
recovery_target_time = '${new Date(backupId).toISOString().replace("T", " ").replace("Z", "+00")}'
recovery_target_action = 'promote'
`,
                );
                await writeFile(resolve(path, "recovery.signal"), "");
                return readRecovered(
                  path,
                  recoveryPort,
                  password,
                  ca,
                  scope.serviceId,
                );
              },
            );
          }
          return inspectPostgresBackup(attachment, backupId, signal, (path) =>
            readRecovered(path, recoveryPort, password, ca, scope.serviceId),
          );
        };
        current = {
          activity,
          target: scope,
          signal,
          open: () => createConnection({ host: "127.0.0.1", port }),
        };
        if (ports && endpointVolume && endpointVolume !== scope.volumeId) {
          endpoint.abort();
          endpoint = new AbortController();
          ports = undefined;
        }
        ports ??= await listenForClients(scope, data, ca, sourceId);
        endpointVolume = scope.volumeId;
        ready = true;
        process.send!({ id, ready, ports });
      });
      yield* monitor;
    });
    await Effect.runPromiseExit(program.pipe(Effect.scoped), { signal });
    if (current?.signal === signal) current = undefined;
    if (!signal.aborted) {
      controller.abort();
      if (!ready) process.send!({ id, ready: false });
    }
  },
);
