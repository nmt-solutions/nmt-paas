import { once } from "node:events";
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
let lifetime: AbortController | undefined;
process.on(
  "message",
  async ({
    scope,
    port,
    ca,
    bootstrap,
    id,
    sourceId,
  }: {
    scope: ExecutionCommand;
    port: number;
    ca: string;
    bootstrap: string;
    id: string;
    sourceId: string;
  }) => {
    lifetime?.abort();
    lifetime = new AbortController();
    const { signal } = lifetime;
    const ready = await Effect.runPromiseExit(
      db.initializePostgres(
        scope,
        (role, password) =>
          new Client({
            host: role === "consumer" ? "127.0.0.1" : "::1",
            port,
            ssl: { ca, servername: `${scope.serviceId}.postgres.internal` },
            database: "postgres",
            user: role === "consumer" ? "nmt_consumer" : "postgres",
            password: password ?? bootstrap,
            connectionTimeoutMillis: 3000,
          }),
      ),
    );
    if (ready._tag !== "Success") {
      process.send!({ id, ready: false });
      return;
    }
    const attachment = {
      target: scope,
      signal,
      open: () => createConnection({ host: "127.0.0.1", port }),
    };
    async function listen(peer: Parameters<typeof network.postgresGateway>[1]) {
      const server = createServer(network.postgresGateway(attachment, peer));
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
      service: await listen({ ...peer, kind: "service", serviceId: sourceId }),
      unrelated: await listen({
        ...peer,
        kind: "owner",
        ownerId: "user_other",
      }),
    };
    process.send!({ id, ready: true, ports });
  },
);
