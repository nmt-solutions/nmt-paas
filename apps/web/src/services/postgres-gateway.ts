import "server-only";
import { once } from "node:events";
import type { SecureContext } from "node:tls";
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
import {
  addressKey,
  writer,
  type DatabaseScope,
  type DatabaseEndpoint,
} from "./postgres";
import { SecretCustody, SecretError } from "./secret-custody";
import { SecretRoot, currentPostgresAccess } from "./scoped-secrets";
import { PostgresAdmission } from "./postgres-admission";
import type { PostgresActivity } from "./postgres-activity";
import { wakePostgres } from "./bounded-executions";
import { checkStatus } from "./resource-starts";
import {
  readBytes,
  secureWriter,
  sslRequest,
  verifyCredentials,
  wakeHandshake,
} from "./postgres-wake";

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
  // The endpoint stays bound to the original owner, service and volume
  // across detach. Only the broker updates the exact execution capability.
  target: DatabaseEndpoint;
  volumeId: string;
  current: () =>
    | undefined
    | {
        target: DatabaseScope;
        activity: PostgresActivity;
        signal: AbortSignal;
        open: () => Socket;
      };
  context: SecureContext;
  ca: Buffer;
  signal: AbortSignal;
};

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

function denied() {
  return new SecretError({ status: 404 });
}

async function authorizePeer(
  tx: Tx,
  scope: DatabaseScope,
  run: { volumeId: string; executionId: string },
  custody: SecretCustody["Service"],
  peer: Peer,
  remote?: string,
  version?: number,
) {
  if (
    peer !== "external" &&
    ((peer.kind !== "owner" && peer.kind !== "service") ||
      scope.ownerId !== peer.ownerId ||
      scope.projectId !== peer.projectId ||
      scope.environmentId !== peer.environmentId)
  )
    throw denied();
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
              and (${checkStatus.unavailable} or ${checkStatus.expiredCheck}
                or ${starts.execution}->>'state' is distinct from 'running'
                or ${starts.execution}->>'stopRequested'='true'))`,
        ),
      );
    if (!binding || (version !== undefined && version !== binding.version))
      throw new SecretError({ status: 404 });
    return { version: binding.version, policy };
  }
  return { version: policy.version, policy };
}

const check = Effect.fnUntraced(
  function* (
    attachment: Attachment,
    target: DatabaseScope | DatabaseEndpoint,
    peer: Peer,
    remote?: string,
    version?: number,
  ) {
    const approval = yield* PostgresAdmission;
    const original = attachment.target;
    if (
      !approval ||
      original.ownerId !== target.ownerId ||
      original.projectId !== target.projectId ||
      original.serviceId !== target.serviceId ||
      original.environmentId !== target.environmentId
    )
      return yield* denied();
    const custody = yield* SecretCustody;
    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const { run, canConnect, sleeping, scope, requestId } = await writer(
            tx,
            target,
            approval,
            undefined,
            version === undefined,
          );
          if (
            run.volumeId !== attachment.volumeId ||
            (!sleeping && !canConnect)
          )
            throw denied();
          const current = { ...scope, requestId, executionId: run.executionId };
          const access = await authorizePeer(
            tx,
            current,
            run,
            custody,
            peer,
            remote,
            version,
          );
          return {
            target: current,
            sleeping,
            version: access.version,
            wakeFrom: run.postgresWakeFrom,
          };
        }),
      catch: denied,
    });
  },
  Effect.provide(SecretCustody.layer),
  Effect.timeout("1 second"),
);

// Keep the independent custody connection scoped to the claim. The
// broker will need a new session when it validates the retained cluster.
const authorizeWake = Effect.fnUntraced(
  function* (
    tx: Tx,
    successor: {
      volumeId: string;
      executionId: string;
      environmentId: string;
      postgresCredentialVolume?: string;
    },
    request: {
      target: DatabaseScope;
      attachment: Attachment;
      peer: Peer;
      remote?: string;
      version: number;
      password: Buffer;
      socket: Socket;
    },
  ) {
    const custody = yield* SecretCustody;
    const root = yield* SecretRoot;
    const { target, attachment, peer, remote, version, password, socket } =
      request;
    return yield* Effect.tryPromise(async () => {
      if (
        successor.volumeId !== attachment.volumeId ||
        successor.environmentId !== target.environmentId ||
        attachment.signal.aborted ||
        socket.destroyed
      )
        throw denied();
      const source = {
        volumeId: attachment.volumeId,
        postgresCredentialVolume: successor.postgresCredentialVolume,
        executionId: target.executionId,
      };
      const { policy } = await authorizePeer(
        tx,
        target,
        source,
        custody,
        peer,
        remote,
        version,
      );
      await verifyCredentials(
        tx,
        target,
        source.postgresCredentialVolume ?? source.volumeId,
        password,
        root,
        custody,
      );
      password.fill(0);
      if (policy.addresses.length) {
        // Only idle wake inherits an explicit opt-in. A manual start is private.
        await currentPostgresAccess(tx, target, successor, custody, {
          version: 0,
          addresses: policy.addresses,
        });
      }
      if (socket.destroyed || attachment.signal.aborted) throw denied();
    });
  },
  Effect.provide(SecretCustody.layer),
  Effect.provide(SecretRoot.layer),
);

const wake = Effect.fnUntraced(function* (
  socket: Socket,
  attachment: Attachment,
  target: DatabaseScope,
  peer: Peer,
  version: number,
) {
  const remote = socket.remoteAddress;
  const login = yield* Effect.tryPromise((signal) =>
    wakeHandshake(socket, attachment.context, signal),
  ).pipe(Effect.timeout("5 seconds"));
  // A concurrent connection can join only the successor of this exact
  // suspension. After commit, finish the bounded dispatch and settlement
  // even if the initiating client disappears.
  yield* wakePostgres(target, (tx, successor) =>
    Effect.runPromise(
      authorizeWake(tx, successor, {
        target,
        attachment,
        peer,
        remote,
        version,
        socket,
        password: login.password,
      }),
    ),
  ).pipe(
    Effect.catchTag("StartInProgress", () => Effect.void),
    Effect.ensuring(Effect.sync(() => login.password.fill(0))),
    Effect.uninterruptible,
  );
  for (let attempt = 0; attempt < 60; attempt++) {
    const current = attachment.current();
    if (current && current.target.executionId !== target.executionId) {
      const access = yield* check(
        attachment,
        current.target,
        peer,
        remote,
      ).pipe(Effect.catch(() => Effect.succeed(null)));
      if (access) {
        if (
          access.sleeping ||
          access.wakeFrom !== target.executionId ||
          (peer !== "external" &&
            peer.kind === "service" &&
            access.version !== version)
        )
          return yield* denied();
        return {
          current,
          version: access.version,
          client: login.client,
          startup: login.startup,
        };
      }
    }
    yield* Effect.sleep("100 millis");
  }
  return yield* denied();
});

const serve = Effect.fn("servePostgres")(function* (
  socket: Socket,
  attachment: Attachment,
  peer: Peer,
) {
  const remote = socket.remoteAddress;
  const header = yield* Effect.tryPromise((signal) =>
    readBytes(socket, 8, signal),
  ).pipe(Effect.timeout("5 seconds"));
  if (!header.equals(sslRequest)) return;
  const original = attachment.current();
  const access = yield* check(
    attachment,
    original?.target ?? attachment.target,
    peer,
    remote,
  );
  const cold = access.sleeping
    ? yield* wake(socket, attachment, access.target, peer, access.version)
    : null;
  const current = cold?.current ?? original;
  const version = cold?.version ?? access.version;
  if (!current || current.signal.aborted) return;
  const detach = () => socket.destroy();
  current.signal.addEventListener("abort", detach, { once: true });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => current.signal.removeEventListener("abort", detach)),
  );
  const raw = yield* Effect.acquireRelease(Effect.try(current.open), (socket) =>
    Effect.sync(() => socket.destroy()),
  );
  raw.on("error", () => raw.destroy());
  raw.once("close", detach);
  yield* Effect.tryPromise((signal) => once(raw, "connect", { signal })).pipe(
    Effect.timeout("5 seconds"),
  );
  const upstream = cold
    ? yield* Effect.tryPromise((signal) =>
        secureWriter(raw, current.target.serviceId, attachment.ca, signal),
      ).pipe(Effect.timeout("5 seconds"))
    : raw;
  yield* check(attachment, current.target, peer, remote, version);
  const client = cold?.client ?? socket;
  if (!current.activity.attach(client)) return;
  upstream.write(cold?.startup ?? header);
  client.pipe(upstream).pipe(client);
  while (true) {
    yield* Effect.sleep("500 millis");
    yield* check(attachment, current.target, peer, remote, version);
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
