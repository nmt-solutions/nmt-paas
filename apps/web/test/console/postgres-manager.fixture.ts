import { once } from "node:events";
import { readdir, stat } from "node:fs/promises";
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

process.on(
  "message",
  async ({
    scope,
    action,
    data,
    port,
    ca,
    bootstrap,
    id,
    sourceId,
  }: {
    scope: ExecutionCommand;
    action?: string;
    data: string;
    port: number;
    ca: string;
    bootstrap: string;
    id: string;
    sourceId: string;
  }) => {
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
        { volumeId: scope.volumeId, usedBytes: () => clusterBytes(data) },
      );
      yield* Effect.tryPromise(async () => {
        const attachment = {
          target: scope,
          signal,
          open: () => createConnection({ host: "127.0.0.1", port }),
        };
        async function listen(
          peer: Parameters<typeof network.postgresGateway>[1],
        ) {
          const server = createServer(
            network.postgresGateway(attachment, peer),
          );
          server.listen({ port: 0, host: "127.0.0.1", signal });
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
        const ports = {
          private: await listen({ ...peer, kind: "owner" }),
          external: await listen("external"),
          service: await listen({
            ...peer,
            kind: "service",
            serviceId: sourceId,
          }),
          unrelated: await listen({
            ...peer,
            kind: "owner",
            ownerId: "user_other",
          }),
        };
        ready = true;
        process.send!({ id, ready, ports });
      });
      yield* monitor;
    });
    await Effect.runPromiseExit(program.pipe(Effect.scoped), { signal });
    if (!signal.aborted) {
      controller.abort();
      if (!ready) process.send!({ id, ready: false });
    }
  },
);
