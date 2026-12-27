import "server-only";
import { createServer } from "node:tls";
import * as Effect from "effect/Effect";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import { listenLoopback, type MutualTLS } from "./attachment-listeners";
import { initializePostgres } from "./postgres";
import { postgresEnabled } from "./postgres-admission";
import { postgresGateway } from "./postgres-gateway";
import { PostgresActivity } from "./postgres-activity";

type Initialization = Parameters<typeof initializePostgres>;
type Gateway = Parameters<typeof postgresGateway>;
type Writer = NonNullable<ReturnType<Gateway[0]["current"]>>;

// Keep the SQL monitor, physical backup stream and every consumer socket
// in one lifetime. Initialization checks the writer, TLS logins and volume
// before the endpoint can see the new handle.
export const serveWriter = Effect.fn("serveWriter")(function* (
  command: Initialization[0],
  connection: Initialization[1],
  activity: PostgresActivity,
  volume: Initialization[3],
  backup: Initialization[4],
  open: Writer["open"],
  ready: (writer: Writer) => Promise<void>,
) {
  const monitor = yield* initializePostgres(
    command,
    connection,
    activity,
    volume,
    backup,
  );
  const lifetime = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.sync(() => controller.abort()),
  );
  const writer = { activity, target: command, signal: lifetime.signal, open };
  yield* joinedRequest({
    try: () => ready(writer),
    catch: () => new Error("Gateway unavailable"),
  });
  yield* monitor;
});

// One durable private endpoint per service volume. An anonymous loopback
// socket cannot claim an owner or a service identity. The SQL session still
// needs its own TLS handshake and password inside the authenticated tunnel.
export function postgresEndpoint(attachment: Omit<Gateway[0], "current">) {
  if (!postgresEnabled || attachment.signal.aborted)
    throw new Error("PostgreSQL unavailable");
  let current: Writer | undefined;
  let generation = 0;
  let attaching = false;
  const unavailable = () => new Error("Writer unavailable");
  return {
    listen(
      peer: Exclude<Gateway[1], "external">,
      identity: MutualTLS,
      leaf: Buffer,
    ) {
      if (!leaf.length) throw unavailable();
      const accept = postgresGateway(
        { ...attachment, current: () => current },
        peer,
      );
      const server = createServer(
        {
          key: identity.key,
          cert: identity.cert,
          ca: identity.ca,
          minVersion: "TLSv1.3",
          requestCert: true,
          rejectUnauthorized: true,
          handshakeTimeout: 5000,
        },
        (socket) => {
          if (
            !socket.authorized ||
            !socket.getPeerX509Certificate()?.raw.equals(leaf)
          ) {
            socket.destroy();
            return;
          }
          accept(socket);
        },
      );
      return listenLoopback(server, attachment.signal);
    },
    async attach(
      command: Initialization[0],
      connection: Initialization[1],
      open: Writer["open"],
      volume: Initialization[3],
      backup: Initialization[4],
      signal: AbortSignal,
      ready: () => Promise<void>,
    ) {
      const scope = attachment.target;
      if (
        attaching ||
        signal.aborted ||
        attachment.signal.aborted ||
        command.volumeId !== attachment.volumeId ||
        command.serviceId !== scope.serviceId ||
        command.projectId !== scope.projectId ||
        command.environmentId !== scope.environmentId ||
        command.ownerId !== scope.ownerId ||
        command.generation <= generation
      )
        throw unavailable();
      attaching = true;
      try {
        const program = serveWriter(
          command,
          connection,
          new PostgresActivity(),
          volume,
          backup,
          open,
          async (writer) => {
            current = writer;
            generation = command.generation;
            await ready();
          },
        );
        const exit = await Effect.runPromiseExit(Effect.scoped(program), {
          signal: AbortSignal.any([signal, attachment.signal]),
        });
        if (
          exit._tag === "Failure" &&
          !signal.aborted &&
          !attachment.signal.aborted
        )
          throw unavailable();
      } finally {
        current = undefined;
        attaching = false;
      }
    },
  };
}
