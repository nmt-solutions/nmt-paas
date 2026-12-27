import { once } from "node:events";
import { X509Certificate } from "node:crypto";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { TLSSocket } from "node:tls";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Pool } from "pg";
import { databaseFor } from "@repo/database/access-layer/connection";
import { sql } from "@repo/database/drizzle-orm";
import { chunkBytes, releaseBytes, TransferLimit } from "./public-transfer";
import { customDomain, type DomainPolicy } from "./domain-policy";
import { numberedApp } from "../config/production-sites";
import type { productionTarget } from "./production";

type ServingGuest = NonNullable<
  Effect.Success<ReturnType<typeof productionTarget>>
>;
export type ProductionLookup = (
  scope: Parameters<typeof productionTarget>[0],
) => Effect.Effect<ServingGuest | null, unknown>;

// Only the infrastructure supplying a ready service attachment can open the
// destination. A claim, public DNS answer or request header is never a dialer.
export type HostedTarget = {
  readonly projectId: number;
  readonly serviceId: string;
  readonly environmentId: string;
  readonly ownerId: string;
  readonly port: number;
  readonly guest?: Omit<ServingGuest, "port">;
  readonly open: () => Socket;
  readonly signal: AbortSignal;
};

type IngressPolicy = DomainPolicy & {
  verification: boolean;
  routing: boolean;
  trustedProxies: readonly string[];
  proofHours: number;
  ports: { frontend: number; backend: number };
};

class NoRoute extends Schema.TaggedError<NoRoute>()("NoRoute", {}) {}

function authority(client: IncomingMessage, policy: IngressPolicy) {
  const hosts = client.headersDistinct.host;
  if (hosts?.length !== 1 || !hosts[0]) return;
  const name = customDomain(hosts[0].replace(/:443$/, ""), policy);
  if (!name) return;
  const peer = client.socket;
  const trusted =
    peer.remoteAddress && policy.trustedProxies.includes(peer.remoteAddress);
  // The socket identifies the last hop. A forwarded IP never establishes trust.
  // A terminating proxy must preserve Host and replace all forwarding headers.
  if (trusted) {
    if (
      client.headers.forwarded !== undefined ||
      client.headers["x-forwarded-proto"] !== "https" ||
      client.headers["x-forwarded-host"] !== hosts[0] ||
      (client.headers["x-forwarded-port"] ?? "443") !== "443"
    ) {
      return;
    }
  } else if (!(peer instanceof TLSSocket) || peer.servername !== name) {
    return;
  }
  return name;
}

function matchesGuest(target: HostedTarget, serving: ServingGuest) {
  const guest = target.guest;
  return (
    !!guest &&
    target.port === serving.port &&
    guest.executionId === serving.executionId &&
    guest.generation === serving.generation &&
    guest.releaseId === serving.releaseId &&
    guest.image === serving.image
  );
}

type Database = ReturnType<typeof databaseFor>;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

function routeFor(
  db: Database,
  activation: { publicWorkloads: boolean },
  policy: IngressPolicy,
  targets: readonly HostedTarget[],
  name: string,
  production?: ProductionLookup,
) {
  const enabled = () =>
    activation.publicWorkloads &&
    policy.verification &&
    policy.routing &&
    customDomain(name, policy) === name;
  // Reuse exactly the same proof, recovery and ownership checks before
  // dialing and when locking the binding for a response debit.
  const binding = sql`
        SELECT d.id, d."ownerId", d."projectId", d."environmentId", d."serviceId", s.kind,
          (s.source IS NOT NULL OR EXISTS (
            SELECT 1 FROM "ResourceStarts" r
            WHERE r."serviceId"=s.id AND r.workload=s.kind::text AND r.release IS NOT NULL
          )) AS managed
        FROM "DomainNames" n
        JOIN "ServiceDomains" d ON d.id=n."serviceDomainId" AND d.domain=n.domain
        JOIN "Projects" p ON p.id=d."projectId" AND p."userId"=d."ownerId"
          AND p."productionEnvironmentId"=d."environmentId" AND p."resourceStatus"='active'
        JOIN "ProjectServices" s ON s.id=d."serviceId" AND s."projectId"=p.id
          AND s.retirement IS NULL
          AND s."createdBy"=d."ownerId" AND s.kind IN ('frontend','backend')
        WHERE n.domain=${name} AND d.attempt IS NULL AND d.failure IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "ResourceStarts" r
            WHERE r."serviceId"=s.id AND r.workload=s.kind::text
              AND r.state='recovery'
              AND (r.release IS NULL OR r."ownerId"<>d."ownerId"
                OR r."projectId"<>d."projectId" OR r."environmentId"<>d."environmentId")
          )
          AND n."verifiedAt" <= statement_timestamp()
          AND n."verifiedAt" > statement_timestamp() - ${policy.proofHours} * interval '1 hour'`;
  type Binding = Pick<
    HostedTarget,
    "ownerId" | "projectId" | "environmentId" | "serviceId"
  > & {
    id: string;
    kind: "frontend" | "backend";
    managed: boolean;
  };
  return Effect.fnUntraced(function* () {
    if (!enabled()) return yield* new NoRoute();
    const { rows } = yield* Effect.tryPromise({
      try: () => db.execute<Binding>(binding),
      catch: () => new NoRoute(),
    }).pipe(Effect.timeout("1 second"));
    const row = rows[0];
    if (!enabled() || !row) return yield* new NoRoute();
    if (numberedApp(name) && !row.managed) return yield* new NoRoute();

    // A saved source can describe the next release. Only the current serving
    // guest can authorize a managed attachment, including during replacement.
    let serving: ServingGuest | null = null;
    if (row.managed) {
      if (!production) return yield* new NoRoute();
      serving = yield* production(row).pipe(
        Effect.timeout("1 second"),
        Effect.mapError(() => new NoRoute()),
      );
      if (!serving || !enabled()) return yield* new NoRoute();
    }
    const matches = targets.filter(
      (target) =>
        target.ownerId === row.ownerId &&
        target.projectId === row.projectId &&
        target.environmentId === row.environmentId &&
        target.serviceId === row.serviceId &&
        !target.signal.aborted &&
        (serving
          ? matchesGuest(target, serving)
          : !target.guest && target.port === policy.ports[row.kind]),
    );
    const target = matches[0];
    if (!target || matches.length !== 1) return yield* new NoRoute();
    const authorize = async (tx: Tx) => {
      const locked = await tx.execute<Binding>(
        sql`${binding} for share of p, s, n, d`,
      );
      const current = locked.rows[0];
      if (
        !enabled() ||
        !current ||
        current.id !== row.id ||
        current.managed !== row.managed ||
        current.ownerId !== target.ownerId ||
        current.projectId !== target.projectId ||
        current.serviceId !== target.serviceId ||
        current.environmentId !== target.environmentId ||
        target.signal.aborted
      ) {
        throw new NoRoute();
      }
    };
    return { target, id: row.id, authorize };
  });
}

// Prepare one dedicated app tunnel for the private transport. This is not
// an authority to serve traffic. Every request still runs routeFor again.
export async function customerTunnel(
  pool: Pool,
  activation: { publicWorkloads: boolean },
  policy: IngressPolicy,
  targets: readonly HostedTarget[],
  production: ProductionLookup | undefined,
  listener: { host: string; port: number; cert: Buffer; signal: AbortSignal },
  hostname: string,
  tunnelId: string,
) {
  listener.signal.throwIfAborted();
  if (
    !numberedApp(hostname) ||
    !Schema.is(Schema.String.check(Schema.isUUID()))(tunnelId) ||
    listener.host !== "127.0.0.1" ||
    !Number.isInteger(listener.port) ||
    listener.port < 1 ||
    listener.port > 65535 ||
    !new X509Certificate(listener.cert).checkHost(hostname, {
      subject: "never",
    })
  ) {
    throw new NoRoute();
  }

  const check = routeFor(
    databaseFor(pool),
    activation,
    policy,
    targets,
    hostname,
    production,
  );
  const { target, id } = await Effect.runPromise(check(), {
    signal: listener.signal,
  });
  const signal = AbortSignal.any([listener.signal, target.signal]);
  signal.throwIfAborted();

  return {
    bindingId: id,
    signal,
    record: {
      type: "CNAME",
      name: hostname,
      content: tunnelId + ".cfargotunnel.com",
      proxied: true,
    },
    config: {
      ingress: [
        {
          hostname,
          service: "https://127.0.0.1:" + listener.port,
          originRequest: { originServerName: hostname, noTLSVerify: false },
        },
        { service: "http_status:404" },
      ],
    },
  };
}

async function deliver(
  db: Database,
  target: HostedTarget,
  authorize: (tx: Tx) => Promise<void>,
  reply: IncomingMessage,
  response: ServerResponse,
  signal: AbortSignal,
) {
  response.statusCode = reply.statusCode ?? 502;
  response.setHeader(
    "content-type",
    reply.headers["content-type"] ?? "application/octet-stream",
  );
  response.setHeader("X-Content-Type-Options", "nosniff");

  // Never trust a guest length for the debit. Stop on a partial stream
  // instead of appending a platform error to a customer response.
  for await (const data of reply) {
    for (let offset = 0; offset < data.length; offset += chunkBytes) {
      const part = data.subarray(offset, offset + chunkBytes);
      await Effect.runPromise(
        releaseBytes(db, target, authorize, part.length),
        { signal },
      );
      signal.throwIfAborted();
      if (!response.write(part)) await once(response, "drain", { signal });
    }
  }
  response.end();
}

function send(
  db: Database,
  target: HostedTarget,
  authorize: (tx: Tx) => Promise<void>,
  client: IncomingMessage,
  response: ServerResponse,
  name: string,
  socket: Socket,
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    const headers: Record<string, string> = {
      host: name,
      "x-forwarded-proto": "https",
      "x-forwarded-host": name,
    };
    // Reconstruct origin and framing. Do not forward console credentials,
    // proxy chains or hop-by-hop headers to a customer service.
    for (const key of [
      "accept",
      "content-type",
      "accept-language",
      "user-agent",
    ]) {
      const value = client.headers[key];
      if (typeof value === "string") headers[key] = value;
    }
    const upstream = request(
      {
        method: client.method,
        path: client.url,
        headers,
        signal,
        createConnection: () => socket,
      },
      (reply) => {
        response.once("finish", resolve);
        void deliver(db, target, authorize, reply, response, signal).catch(
          reject,
        );
      },
    );
    upstream.once("error", reject);
    client.pipe(upstream);
  });
}

const forward = Effect.fn("forwardHostedRequest")(function* (
  db: Database,
  check: ReturnType<typeof routeFor>,
  client: IncomingMessage,
  response: ServerResponse,
  name: string,
) {
  const { target, id, authorize } = yield* check();
  // HEAD (including the platform TLS probe) has no response body. For all
  // other calls, refuse a spent month before triggering guest side effects.
  if (client.method !== "HEAD") {
    yield* releaseBytes(db, target, authorize, 0, 1);
  }
  const socket = yield* Effect.acquireRelease(
    Effect.try({ try: () => target.open(), catch: () => new NoRoute() }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  socket.on("error", () => socket.destroy());
  yield* Effect.tryPromise({
    try: (signal) => once(socket, "connect", { signal }),
    catch: () => new NoRoute(),
  }).pipe(Effect.timeout("5 seconds"));

  const confirm = Effect.fnUntraced(function* () {
    const route = yield* check();
    if (route.target !== target || route.id !== id) return yield* new NoRoute();
  });
  // A slow handshake or long response must not outlive the binding.
  yield* confirm();
  const transfer = Effect.tryPromise({
    try: (signal) =>
      send(
        db,
        target,
        authorize,
        client,
        response,
        name,
        socket,
        AbortSignal.any([signal, target.signal]),
      ),
    catch: (cause) => (cause instanceof TransferLimit ? cause : new NoRoute()),
  });
  const monitor = Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep("500 millis");
      yield* confirm();
    }
  });
  yield* Effect.raceFirst(transfer, monitor);
});

export function hostedIngress(
  pool: Pool,
  activation: { publicWorkloads: boolean },
  policy: IngressPolicy,
  targets: readonly HostedTarget[],
  production?: ProductionLookup,
) {
  const db = databaseFor(pool);
  return (client: IncomingMessage, response: ServerResponse) => {
    response.setHeader("Cache-Control", "no-store");
    const deny = () => {
      if (response.writableEnded) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(404).end("Domain unavailable.");
    };
    const name = authority(client, policy);
    if (
      !name ||
      !client.url?.startsWith("/") ||
      client.url.startsWith("//") ||
      client.url.includes("\\")
    ) {
      deny();
      return;
    }
    const closed = new AbortController();
    response.once("close", () => closed.abort());
    const check = routeFor(db, activation, policy, targets, name, production);
    const task = forward(db, check, client, response, name).pipe(
      Effect.catchTag("TransferLimit", () =>
        Effect.sync(() => {
          if (response.headersSent) response.destroy();
          else
            response
              .writeHead(429, { "Content-Type": "text/plain; charset=utf-8" })
              .end("Monthly transfer limit reached. Try again next month.");
        }),
      ),
    );
    void Effect.runPromiseExit(Effect.scoped(task), {
      signal: closed.signal,
    }).then((exit) => {
      if (exit._tag === "Failure") deny();
    });
  };
}
