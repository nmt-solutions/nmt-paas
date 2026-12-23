import "server-only";
import { once } from "node:events";
import type { Socket } from "node:net";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, inArray, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ServiceBindings as bindings,
  ProjectServices as services,
  ResourceStarts as starts,
} from "@repo/database/schema";
import settings from "../config/postgresql.json";
import { addressKey, writer, type DatabaseScope } from "./postgres";
import { SecretCustody, SecretError } from "./secret-custody";
import { currentPostgresAccess } from "./scoped-secrets";
import { PostgresAdmission } from "./postgres-admission";

// A trusted attachment supplies both the private peer identity and a
// capability for one writer's consumer socket. Never dial user input.
type PrivatePeer = Pick<
  DatabaseScope,
  "projectId" | "ownerId" | "environmentId"
>;
type Peer =
  | (PrivatePeer & ({ kind: "owner" } | { kind: "service"; serviceId: string }))
  | "external";
type Attachment = {
  target: DatabaseScope;
  open: () => Socket;
  signal: AbortSignal;
};

const check = Effect.fnUntraced(
  function* (
    target: DatabaseScope,
    peer: Peer,
    remote?: string,
    version?: number,
  ) {
    const approval = yield* PostgresAdmission;
    if (
      !approval ||
      (peer !== "external" &&
        ((peer.kind !== "owner" && peer.kind !== "service") ||
          target.ownerId !== peer.ownerId ||
          target.projectId !== peer.projectId ||
          target.environmentId !== peer.environmentId))
    )
      return yield* new SecretError({ status: 404 });
    const custody = yield* SecretCustody;
    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const { scope, run, canConnect } = await writer(
            tx,
            target,
            approval.image,
          );
          if (!canConnect) throw new SecretError({ status: 404 });
          const policy = await currentPostgresAccess(tx, scope, run, custody);
          if (peer === "external") {
            const address = remote && addressKey(remote);
            if (
              !settings.externalDomain ||
              !address ||
              !policy.addresses.includes(address) ||
              (version !== undefined && version !== policy.version)
            )
              throw new SecretError({ status: 404 });
          }
          if (peer !== "external" && peer.kind === "service") {
            // The network attachment identifies the source. The SQL password
            // alone must never grant a sibling permission to reach this peer.
            const [binding] = await tx
              .select({ version: bindings.version })
              .from(bindings)
              .innerJoin(services, eq(services.id, bindings.sourceId))
              .where(
                and(
                  eq(bindings.ownerId, scope.ownerId),
                  eq(bindings.projectId, scope.projectId),
                  eq(bindings.environmentId, scope.environmentId),
                  eq(bindings.sourceId, peer.serviceId),
                  eq(bindings.targetId, scope.serviceId),
                  eq(bindings.port, 5432),
                  eq(bindings.enabled, true),
                  eq(services.createdBy, scope.ownerId),
                  eq(services.projectId, scope.projectId),
                  isNull(services.retirement),
                  inArray(services.kind, ["frontend", "backend", "job"]),
                  sql`not exists (select 1 from ${starts} where ${starts.serviceId}=${peer.serviceId}
              and ${starts.state}='recovery' and ${starts.workload} not in ('build','maintenance')
              and (${starts.execution}->>'state' is distinct from 'running'
                or ${starts.execution}->>'stopRequested'='true'))`,
                ),
              );
            if (
              !binding ||
              (version !== undefined && version !== binding.version)
            )
              throw new SecretError({ status: 404 });
            return binding.version;
          }
          return policy.version;
        }),
      catch: () => new SecretError({ status: 503 }),
    });
  },
  Effect.provide(SecretCustody.layer),
  Effect.timeout("1 second"),
);

const serve = Effect.fn("servePostgres")(function* (
  socket: Socket,
  attachment: Attachment,
  peer: Peer,
) {
  const remote = socket.remoteAddress;
  const version = yield* check(attachment.target, peer, remote);
  // PostgreSQL negotiates TLS with a fixed SSLRequest. The dedicated
  // peer independently accepts only hostssl with SCRAM authentication.
  const header = yield* Effect.tryPromise(async (signal) => {
    let request = socket.read(8) as Buffer | null;
    while (!request) {
      await once(socket, "readable", { signal });
      request = socket.read(8) as Buffer | null;
    }
    return request;
  }).pipe(Effect.timeout("5 seconds"));
  if (!header.equals(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]))) return;
  const upstream = yield* Effect.acquireRelease(
    Effect.try(attachment.open),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  upstream.on("error", () => upstream.destroy());
  upstream.once("close", () => socket.destroy());
  yield* Effect.tryPromise((signal) =>
    once(upstream, "connect", { signal }),
  ).pipe(Effect.timeout("5 seconds"));
  yield* check(attachment.target, peer, remote, version);
  upstream.write(header);
  socket.pipe(upstream).pipe(socket);
  while (true) {
    yield* Effect.sleep("500 millis");
    yield* check(attachment.target, peer, remote, version);
  }
});

export function postgresGateway(attachment: Attachment, peer: Peer) {
  return (socket: Socket) => {
    const closed = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => closed.abort());
    const signal = AbortSignal.any([attachment.signal, closed.signal]);
    const program = serve(socket, attachment, peer).pipe(Effect.scoped);
    void Effect.runPromiseExit(program, { signal }).finally(() =>
      socket.destroy(),
    );
  };
}
