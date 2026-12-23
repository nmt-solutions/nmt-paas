import { once } from "node:events";
import { readdir, stat, readFile } from "node:fs/promises";
import { createSecureContext } from "node:tls";
import { createConnection, createServer } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import * as Effect from "effect/Effect";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";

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
const endpoint = new AbortController();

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
    seconds?: number;
    data: string;
    port: number;
    ca: string;
    bootstrap: string;
    id: string;
    sourceId: string;
  }) => {
    if (previous) {
      ports = await listenForClients(scope, data, ca, sourceId, previous);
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
    if (action && maintenance) {
      const status = await recovery(maintenance, action).catch(() => null);
      process.send!({ id, status });
      return;
    }
    lifetime?.abort();
    lifetime = new AbortController();
    const { signal } = lifetime;
    const controller = lifetime;
    let ready = false;
    const program = Effect.gen(function* () {
      const activity = new PostgresActivity(() => performance.now() + offset);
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
      );
      yield* Effect.tryPromise(async () => {
        current = {
          activity,
          target: scope,
          signal,
          open: () => createConnection({ host: "127.0.0.1", port }),
        };
        ports ??= await listenForClients(scope, data, ca, sourceId);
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
