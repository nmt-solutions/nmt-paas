import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { listenHosted } from "../../src/services/attachment-listeners";
import { createConnection } from "node:net";
import { Pool } from "pg";
import { chromium } from "@playwright/test";
import settings from "../../src/config/domains.json" with { type: "json" };
import {
  type HostedTarget,
  type ProductionLookup,
} from "../../src/services/hosted-ingress";
import { domainTLS } from "./domain-tls";

async function listen(server: Server, cleanup: AsyncDisposableStack) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.defer(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  return address.port;
}

export async function hostedFixture(
  cleanup: AsyncDisposableStack,
  databaseURL: string,
  activation: { publicWorkloads: boolean },
  scope: Omit<HostedTarget, "port" | "open" | "signal"> & { port?: number },
  channel?: string,
  production?: ProductionLookup,
) {
  const pool = new Pool({ connectionString: databaseURL });
  cleanup.defer(() => pool.end());
  const accepted: string[] = [];
  const backend = await listen(
    createServer((request, response) => {
      if (
        request.headers.cookie ||
        request.headers.authorization ||
        request.headers.forwarded
      ) {
        response.writeHead(400).end();
        return;
      }
      accepted.push(request.url!);
      if (request.url === "/favicon.ico") {
        response.writeHead(204).end();
        return;
      }
      if (request.url === "/report") {
        response.end(Buffer.alloc(1250000, 65));
        return;
      }
      response.setHeader("content-type", "text/plain");
      response.end(
        `Inventory on ${request.headers.host} via ${request.headers["x-forwarded-proto"]}`,
      );
    }),
    cleanup,
  );
  const lifetime = new AbortController();
  cleanup.defer(() => lifetime.abort());
  const target = {
    ...scope,
    port: scope.port ?? 8080,
    signal: lifetime.signal,
    open: () => createConnection({ host: "127.0.0.1", port: backend }),
  };
  const policy = {
    ...settings,
    verification: true,
    routing: true,
    consoleHost: "localhost",
    hostedZone: "example.invalid",
    trustedProxies: [] as string[],
  };

  const tls = domainTLS();
  const { port } = await listenHosted(
    pool,
    activation,
    policy,
    [target],
    production,
    tls,
    lifetime.signal,
  );
  const browser = await chromium.launch({
    channel,
    args: [
      "--no-proxy-server",
      `--ignore-certificate-errors-spki-list=${tls.pin}`,
      `--host-resolver-rules=MAP shop.customer.test 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1`,
    ],
  });
  cleanup.defer(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  return { page, accepted, target };
}
