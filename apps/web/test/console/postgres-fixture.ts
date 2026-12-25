import { execFileSync, fork, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { once } from "node:events";
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, isAbsolute, resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import type { testNode } from "../../../../tests/preflight-fixture";
import { domainTLS } from "./domain-tls";
import { backupBucket } from "./backup-store";

function writeAccessRules(
  data: string,
  network: "127.0.0.0/24" | "127.0.0.1/32",
) {
  return writeFile(
    join(data, "pg_hba.conf"),
    "hostssl postgres postgres ::1/128 scram-sha-256\n" +
      `hostssl postgres nmt_consumer ${network} scram-sha-256\n`,
  );
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return address.port;
}

// Inherit executable lookup only, never a local PG connection or key.
const system = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    ["path", "systemroot"].includes(name.toLowerCase()),
  ),
);

// Only the upgrade journey uses a previous deployment. Identify the two
// actual toolchains independently of PATH order, with no version aliases.
async function binaries(version: string) {
  const server = process.platform === "win32" ? "postgres.exe" : "postgres";
  const lookup = Object.entries(system).find(
    ([name]) => name.toLowerCase() === "path",
  )?.[1];
  for (const directory of lookup?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue;
    const path = join(directory, server);
    if (!existsSync(path)) continue;
    const output = execFileSync(path, ["--version"], {
      env: { ...system, NODE_ENV: "test" },
      windowsHide: true,
      encoding: "utf8",
    });
    if (output.trim() !== "postgres (PostgreSQL) " + version) continue;
    const image =
      "sha256:" +
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
    return { directory, engine: { version, image } };
  }
  throw new Error("Missing disposable PostgreSQL " + version);
}

// This fixture needs a local PostgreSQL 18.6 distribution on PATH. It has
// no connection to a developer's cluster, configuration or credentials.
export async function postgresFixture(
  node: ReturnType<typeof testNode>,
  dir: string,
  env: Record<string, string>,
  backups: boolean,
  archiveIntervalSeconds: number,
  upgrade: boolean,
) {
  const port = await freePort();
  const settings = JSON.parse(
    await readFile(join(dir, "src/config/postgresql.json"), "utf8"),
  );
  const source = upgrade ? await binaries("18.4") : undefined;
  const target = upgrade ? await binaries("18.6") : undefined;
  const image = target?.engine.image ?? settings.image;
  if (source && target) {
    // Simulate a database provisioned by a prior release in this copy only.
    await writeFile(
      join(dir, "src/services/postgres-provision.ts"),
      `export const initialEngine = () => (${JSON.stringify(source.engine)});`,
    );
  }
  await writeFile(
    join(dir, "src/config/postgresql.json"),
    JSON.stringify({
      enabled: true,
      image,
      upgrade:
        source && target ? { from: source.engine, to: target.engine } : null,
      externalDomain: "sql.example.invalid",
      passed: [
        ...(backups ? ["P10"] : []),
        "P02",
        "P03",
        "P04",
        "P07",
        "P08",
        "P09",
        "P11",
        "P12",
        "P13",
        "P15",
      ],
    }),
  );
  const bucket = backups ? await backupBucket() : undefined;
  if (bucket) {
    await writeFile(
      join(dir, "src/config/postgres-backups.json"),
      JSON.stringify({
        enabled: true,
        archiveIntervalSeconds,
        keyVersion: "v1",
        bucket: bucket.settings.bucket,
      }),
    );
  }
  const recoveryKeys: Record<string, string> = {
    v1: randomBytes(32).toString("hex"),
  };
  const startManager = () =>
    fork(new URL("./postgres-manager.fixture.ts", import.meta.url), [], {
      cwd: dir,
      execArgv: [
        "--import",
        pathToFileURL(resolve("tests/server-only.mjs")).href,
        "--import",
        "tsx",
      ],
      env: {
        ...env,
        NODE_ENV: "test",
        TEMP: dir,
        HOME: dir,
        ...(bucket && {
          ...system,
          POSTGRES_BACKUP_ENDPOINT: bucket.settings.endpoint,
          POSTGRES_BACKUP_ACCESS_KEY: bucket.settings.accessKeyId,
          POSTGRES_BACKUP_SECRET: bucket.settings.secretAccessKey,
          POSTGRES_RECOVERY_KEYS: JSON.stringify(recoveryKeys),
        }),
      },
    });
  let manager = startManager();
  // A clock advance can trigger a resize before its own reply arrives.
  // Match the two independent IPC requests even if they complete out of order.
  function replyFor(id: string) {
    const child = manager;
    return new Promise<{
      id: string;
      ready?: boolean;
      rows?: number[];
      ports?: Record<string, number>;
    }>((resolve, reject) => {
      function receive(reply: { id: string }) {
        if (reply.id !== id) return;
        child.off("message", receive);
        child.off("exit", closed);
        resolve(reply);
      }
      function closed() {
        child.off("message", receive);
        reject(new Error("PostgreSQL fixture closed"));
      }
      child.on("message", receive);
      child.once("exit", closed);
    });
  }
  const sourceId = randomUUID();
  const ports = { private: 0, external: 0, service: 0, unrelated: 0 };
  let cluster: string | undefined;
  const attached = new Set<string>();
  const writers = new Map<string, ExecutionCommand>();
  const reportedRunningMs = new Map<string, number>();
  let writer: string | undefined;
  let serviceId: string | undefined;
  let loseStart = false;
  let toolDir: string | undefined;
  // The local identity service runs on this same event loop. Keep answering
  // session checks while pg_ctl waits for replay and promotion.
  const command = async (binary: string, args: string[]) => {
    const child = spawn(toolDir ? join(toolDir, binary) : binary, args, {
      stdio: "ignore",
      windowsHide: true,
      timeout: 20_000,
      env: {
        NODE_ENV: "test",
        ...system,
        TEMP: dir,
        HOME: dir,
        USERPROFILE: dir,
      },
    });
    const [code] = await once(child, "exit");
    if (code !== 0) throw new Error(`Fixture ${binary} failed`);
  };

  const stop = async () => {
    if (cluster && writer) {
      await command("pg_ctl", ["-D", cluster, "-m", "fast", "-w", "stop"]);
      writer = undefined;
    }
  };
  return {
    sourceId,
    bucket,
    // The workload guest and disk outlive an isolated management restore.
    async disconnectManagement() {
      const exited = once(manager, "exit");
      manager.disconnect();
      await exited;
    },
    reconnectManagement(url: string) {
      env.DEV_DATABASE_URL = url;
      env.PROD_DATABASE_URL = url;
      manager = startManager();
    },
    hasVolume(volumeId: string) {
      const data = join(dir, "volumes", volumeId, "data");
      return attached.has(data) && existsSync(join(data, "PG_VERSION"));
    },
    async withdrawRecoveryKey() {
      const id = randomUUID();
      const reply = replyFor(id);
      manager.send({ id, action: "withdraw-key" });
      await reply;
    },
    async recoveredRows(backupId: string | number, password: string) {
      if (!bucket || !writer)
        throw new Error("Expected a private backup fixture");
      const id = randomUUID();
      const reply = replyFor(id);
      manager.send({ id, backupId, password, port: await freePort() });
      return (await reply).rows;
    },
    loseNextStart() {
      loseStart = true;
    },
    privatePort: () => ports.private,
    reportedRunningMs: (executionId: string) =>
      reportedRunningMs.get(executionId),
    async rotateRecoveryKey(scope: ExecutionCommand) {
      if (!bucket || writer)
        throw new Error("Expected a stopped backup fixture");
      // Keep v1 in independent custody for the original archive. The new
      // broker will write subsequent archives under v2 on the new volume.
      recoveryKeys.v2 = randomBytes(32).toString("hex");
      await writeFile(
        join(dir, "src/config/postgres-backups.json"),
        JSON.stringify({
          enabled: true,
          archiveIntervalSeconds,
          keyVersion: "v2",
          bucket: bucket.settings.bucket,
        }),
      );
      await this.restartGateway(scope);
    },
    async restartGateway({
      ownerId,
      projectId,
      environmentId,
      serviceId,
      volumeId,
    }: ExecutionCommand) {
      if (!cluster || writer) throw new Error("Expected a stopped fixture");
      const exit = once(manager, "exit");
      manager.disconnect();
      await exit;
      manager = startManager();
      const ready = once(manager, "message");
      manager.send({
        scope: { ownerId, projectId, environmentId, serviceId, volumeId },
        data: cluster,
        ca: await readFile(join(cluster, "server.crt"), "utf8"),
        sourceId,
        ports,
      });
      const [reply] = await ready;
      if (!reply.ready) throw new Error("Gateway restart failed");
    },
    async advanceIdle(seconds: number) {
      const id = randomUUID();
      const response = replyFor(id);
      manager.send({ id, seconds });
      await response;
    },
    async recovery(action: "retain" | "warn" | "suspend" | "release") {
      if (!cluster || !writer) throw new Error("Expected a running fixture");
      const id = randomUUID();
      const response = once(manager, "message");
      manager.send({ id, action });
      const [reply] = await response;
      if (reply.id !== id || !reply.status)
        throw new Error("Recovery check failed");
      return reply.status as { wal: number; rows: number[] };
    },
    async setConsumerNetwork(network: "127.0.0.0/24" | "127.0.0.1/32") {
      if (!cluster || writer) throw new Error("Expected a stopped fixture");
      await writeAccessRules(cluster, network);
    },
    async setEventTriggers(enabled: boolean) {
      if (!cluster || writer) throw new Error("Expected a stopped fixture");
      await writeFile(
        join(cluster, "postgresql.auto.conf"),
        enabled ? "" : "event_triggers = off\n",
      );
    },
    async close() {
      await bucket?.close();
      if (manager.connected) {
        const exited = once(manager, "exit");
        manager.disconnect();
        await exited;
      }
      await stop();
    },
    async execute(scope: ExecutionCommand) {
      const pin = scope.postgres;
      if (!pin) return null;
      const tools =
        source && source.engine.version === pin.version ? source : target;
      if (
        pin.image !== (tools?.engine.image ?? image) ||
        pin.version !== (tools?.engine.version ?? "18.6")
      )
        return null;
      if (scope.action === "start") {
        if (writer) return null;
        writers.set(scope.volumeId, scope);
        toolDir = tools?.directory;
        const volume = join(dir, "volumes", scope.volumeId);
        const data = join(volume, "data");
        const bootstrap = randomBytes(30).toString("hex");
        const restoring =
          !scope.postgres.initialize && !attached.has(data) && backups;
        if (restoring) {
          await mkdir(volume);
          const id = randomUUID();
          const response = replyFor(id);
          manager.send({ id, scope, data, action: "stage-restore" });
          if (!(await response).ready) return null;
          await writeFile(join(data, "postgresql.conf"), "", { flag: "wx" });
          await writeFile(join(data, "pg_ident.conf"), "", { flag: "wx" });
        }
        if (pin.initialize) {
          await mkdir(join(dir, "volumes"), { recursive: true });
          await mkdir(volume);
          const password = join(volume, "bootstrap");
          await writeFile(password, bootstrap + "\n", { mode: 0o600 });
          try {
            await command("initdb", [
              "-D",
              data,
              "-U",
              "postgres",
              "-A",
              "scram-sha-256",
              "--no-locale",
              "-E",
              "UTF8",
              "--pwfile=" + password,
            ]);
          } finally {
            await rm(password);
          }
        }
        if (scope.postgres.initialize || restoring) {
          const { cert, key } = domainTLS(
            [
              `${scope.serviceId}.postgres.internal`,
              `${scope.serviceId}.sql.example.invalid`,
            ],
            dir,
          );
          await writeFile(join(data, "server.key"), key, { mode: 0o600 });
          await writeFile(join(data, "server.crt"), cert);
          await writeAccessRules(data, "127.0.0.1/32");
          if (backups) {
            const path = join(data, "pg_hba.conf");
            await writeFile(
              path,
              (await readFile(path, "utf8")).replace(
                "postgres postgres",
                "postgres,replication postgres",
              ),
            );
          }
        } else if (
          !attached.has(data) ||
          !(await readFile(join(data, "PG_VERSION"), "utf8")).startsWith("18")
        )
          return null;
        cluster = data;
        await command("pg_ctl", [
          "-D",
          data,
          "-l",
          join(volume, "log"),
          "-o",
          [
            `-h 127.0.0.1,::1 -p ${port} -c ssl=on -c unix_socket_directories= -c log_min_error_statement=panic`,
            "-c min_wal_size=80MB -c max_wal_size=256MB -c temp_file_limit=64MB",
            "-c shared_buffers=128MB -c work_mem=1MB -c max_parallel_workers_per_gather=0",
            "-c maintenance_work_mem=32MB -c autovacuum_work_mem=32MB -c autovacuum_max_workers=1",
            "-c max_connections=32 -c superuser_reserved_connections=3 -c reserved_connections=5",
          ].join(" "),
          "-w",
          "start",
        ]);
        writer = scope.executionId;
        serviceId = scope.serviceId;
        const id = randomUUID();
        const response = replyFor(id);
        manager.send({
          scope,
          data,
          id,
          sourceId,
          port,
          bootstrap,
          ca: await readFile(join(data, "server.crt"), "utf8"),
        });
        const reply = await response;
        if (!reply.ready) return null;
        attached.add(data);
        Object.assign(ports, reply.ports);
      }
      if (scope.action === "stop" && writer === scope.executionId) {
        await stop();
        manager.send({
          action: "detached",
          scope: writers.get(scope.volumeId),
        });
      }
      const receipt = node.execute(scope);
      if (scope.action === "start" && loseStart) {
        loseStart = false;
        return null;
      }
      const guest = node.vms.get(scope.executionId);
      if (!guest || !receipt) return receipt;
      if (writer !== guest.executionId) return null;
      const runningMs = node.runningMs(scope);
      const ready = node.attest(scope, {
        state: "running",
        runningMs,
        bootId: guest.bootId,
        credentialId: guest.credentialId,
        image: pin.image,
        stage: "ready",
        // Synthetic node evidence only. SQL here runs on a shared Windows
        // filesystem without an ext4 project quota.
        postgresQuota: {
          projectBytes: 1_001_390_080,
          volumeBytes: 3_150_004_224,
        },
      });
      reportedRunningMs.set(guest.executionId, runningMs);
      return ready;
    },
    async denied(channel: keyof typeof ports, password: string, tls = true) {
      try {
        const client = await this.client(channel, password, tls);
        await client.end();
        return false;
      } catch {
        return true;
      }
    },
    async client(channel: keyof typeof ports, password: string, tls = true) {
      if (!ports[channel] || !serviceId || !cluster)
        throw new Error("Missing fixture attachment");
      const domain =
        channel === "external" ? "sql.example.invalid" : "postgres.internal";
      const client = new Client({
        host: "127.0.0.1",
        port: ports[channel],
        user: "nmt_consumer",
        database: "postgres",
        ssl: tls
          ? {
              ca: await readFile(join(cluster, "server.crt")),
              servername: `${serviceId}.${domain}`,
            }
          : false,
        password,
        connectionTimeoutMillis: 10_000,
      });
      client.on("error", () => {});
      await client.connect();
      return client;
    },
  };
}
