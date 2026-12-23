import { once } from "node:events";
import type { Socket } from "node:net";
import type { Pool } from "pg";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// An attachment is provisioned outside the guest. Each ingress belongs to one
// source. The only outbound capability is a handle for one service port.
// Never derive either identity or the handle from the incoming stream.
type Attachment = {
  readonly ownerId: string;
  readonly projectId: number;
  readonly environmentId: string;
  readonly serviceId: string;
  readonly signal: AbortSignal;
};

export type PrivateTarget = Attachment & {
  readonly slot: number;
  readonly port: 8080 | 5432;
  readonly open: (family: 4 | 6) => Socket;
};

type Destination = { address: string; port: number };
type Admission = { readonly publicWorkloads: boolean };

class AccessDenied extends Schema.TaggedError<AccessDenied>()(
  "AccessDenied",
  {},
) {}

// These addresses are local to a source's isolated network. They select a
// capability, never a host to dial. No DNS, default route or subnet fallback.
function route(target: PrivateTarget, destination: Destination) {
  const { slot } = target;
  if (!Number.isInteger(slot) || slot < 1 || slot > 65534) {
    return;
  }
  if (destination.port !== target.port) {
    return;
  }
  if (destination.address === `10.231.${slot >> 8}.${slot & 255}`) {
    return 4;
  }
  if (destination.address === `fd4e:4d54:1::${slot.toString(16)}`) {
    return 6;
  }
}

// Recheck both definitions and their common, current parent on every lease.
// The same predicate fences observations from a previous grant.
const authority = `
  b."ownerId" = $1 AND b."projectId" = $2 AND b."environmentId" = $3
  AND b."sourceId" = $4 AND b."targetId" = $5 AND b.port = $6 AND b.enabled
  AND EXISTS (
    SELECT 1 FROM "Projects" p
    JOIN "ProjectServices" s ON s."projectId" = p.id AND s."createdBy" = p."userId"
    JOIN "ProjectServices" t ON t."projectId" = p.id AND t."createdBy" = p."userId"
    WHERE p.id = b."projectId" AND p."userId" = b."ownerId"
      AND p."productionEnvironmentId" = b."environmentId" AND p."resourceStatus" = 'active'
      AND s.retirement IS NULL AND t.retirement IS NULL
      AND s.id = b."sourceId" AND s.kind IN ('frontend','backend','job')
      AND NOT EXISTS (
        SELECT 1 FROM "ResourceStarts" r
        WHERE r."serviceId" IN (b."sourceId", b."targetId")
          AND r.state='recovery' AND r.workload NOT IN ('build','maintenance')
      )
      AND t.id = b."targetId" AND (
        (t.kind = 'backend' AND b.port = 8080) OR
        (t.kind = 'database' AND b.port = 5432)
      )
  )`;

// A timeout stops the caller waiting, but it cannot cancel a queued pg query.
// Keep the write provisional until the request still has authority to commit.
async function recordObservation(
  pool: Pool,
  admission: Admission,
  signal: AbortSignal,
  values: readonly (string | number | boolean)[],
) {
  const client = await pool.connect();
  let committed = false;
  try {
    signal.throwIfAborted();
    await client.query("BEGIN; SET LOCAL statement_timeout = '900ms'");
    signal.throwIfAborted();
    const result = await client.query<{ version: number }>(
      `UPDATE "ServiceBindings" b
       SET "verifiedAt" = CASE WHEN $8 THEN statement_timestamp() ELSE NULL END
       WHERE ${authority} AND b.version = $7 RETURNING b.version`,
      [...values],
    );
    signal.throwIfAborted();
    if (!admission.publicWorkloads) {
      throw new AccessDenied();
    }
    await client.query("COMMIT");
    committed = true;
    return result;
  } finally {
    // Discard a failed transaction so it rolls back and cannot reach another user.
    client.release(!committed);
  }
}

function policy(
  pool: Pool,
  admission: Admission,
  source: Attachment,
  target: PrivateTarget,
) {
  const scope = [
    source.ownerId,
    source.projectId,
    source.environmentId,
    source.serviceId,
    target.serviceId,
    target.port,
  ];

  return Effect.fnUntraced(function* (
    version?: number,
    observation?: "ready" | "failed",
  ) {
    if (!admission.publicWorkloads) {
      return yield* new AccessDenied();
    }
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        observation && version !== undefined
          ? recordObservation(pool, admission, signal, [
              ...scope,
              version,
              observation === "ready",
            ])
          : pool.query<{ version: number }>(
              `SELECT b.version FROM "ServiceBindings" b WHERE ${authority}`,
              scope,
            ),
      catch: () => new AccessDenied(),
    }).pipe(Effect.timeout("1 second"));
    const current = result.rows[0]?.version;
    if (
      !admission.publicWorkloads ||
      !current ||
      (version !== undefined && current !== version)
    ) {
      return yield* new AccessDenied();
    }
    return current;
  });
}

const connect = Effect.fnUntraced(function* (
  target: PrivateTarget,
  family: 4 | 6,
) {
  const socket = yield* Effect.acquireRelease(
    Effect.try({
      try: () => target.open(family),
      catch: () => new AccessDenied(),
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  socket.on("error", () => socket.destroy());
  yield* Effect.tryPromise({
    try: (signal) => once(socket, "connect", { signal }),
    catch: () => new AccessDenied(),
  });
  if (
    socket.remoteFamily !== `IPv${family}` ||
    socket.remoteAddress?.startsWith("::ffff:")
  ) {
    return yield* new AccessDenied();
  }
  return socket;
});

const forward = Effect.fn("forwardPrivateConnection")(function* (
  check: ReturnType<typeof policy>,
  target: PrivateTarget,
  family: 4 | 6,
  client: Socket,
) {
  const version = yield* check();
  // A half-ready destination cannot receive even the IPv4 payload.
  const [ipv4, ipv6] = yield* Effect.all(
    [connect(target, 4), connect(target, 6)],
    {
      concurrency: 2,
    },
  ).pipe(
    Effect.timeout("10 seconds"),
    Effect.tapError(() => check(version, "failed")),
  );
  if (ipv4.destroyed || ipv6.destroyed) {
    yield* check(version, "failed");
    return;
  }
  yield* check(version, "ready");
  if (client.destroyed || ipv4.destroyed || ipv6.destroyed) {
    return;
  }
  const peer = family === 4 ? ipv4 : ipv6;
  const probe = family === 4 ? ipv6 : ipv4;
  probe.destroy();
  peer.once("close", () => client.destroy());
  client.pipe(peer).pipe(client);

  // The client closing interrupts this loop. Revocation, another generation,
  // or a stalled authority check releases both sockets through the scope.
  while (true) {
    yield* Effect.sleep("500 millis");
    yield* check(version);
  }
});

export function privateNetwork(
  pool: Pool,
  activation: Admission,
  source: Attachment,
  targets: readonly PrivateTarget[],
) {
  return (client: Socket, destination: Destination) => {
    client.on("error", () => client.destroy());
    const matches = targets.filter((target) => route(target, destination));
    const target = matches[0];
    const family = target && route(target, destination);
    if (
      matches.length !== 1 ||
      !target ||
      !family ||
      client.remoteFamily !== `IPv${family}` ||
      client.remoteAddress?.startsWith("::ffff:") ||
      source.signal.aborted ||
      target.signal.aborted ||
      target.ownerId !== source.ownerId ||
      target.projectId !== source.projectId ||
      target.environmentId !== source.environmentId ||
      target.serviceId === source.serviceId
    ) {
      client.destroy();
      return;
    }

    const closed = new AbortController();
    client.once("close", () => closed.abort());
    const signal = AbortSignal.any([
      closed.signal,
      source.signal,
      target.signal,
    ]);
    const check = policy(pool, activation, source, target);
    const transfer = forward(check, target, family, client);
    void Effect.runPromiseExit(Effect.scoped(transfer), { signal }).finally(
      () => client.destroy(),
    );
  };
}
