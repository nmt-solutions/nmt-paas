import "server-only";
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import type { Socket } from "node:net";
import { connect, TLSSocket, type SecureContext } from "node:tls";
import * as Redacted from "effect/Redacted";
import { database } from "@repo/database";
import type { DatabaseScope } from "./postgres";
import { SecretError, type SecretCustody } from "./secret-custody";
import { postgresPassword, type SecretRoot } from "./scoped-secrets";

export const sslRequest = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

function denied() {
  return new SecretError({ status: 404 });
}

export async function readBytes(
  socket: Socket,
  length: number,
  signal: AbortSignal,
) {
  for (;;) {
    const bytes = socket.read(length) as Buffer | null;
    if (bytes) return bytes;
    if (socket.destroyed || socket.readableEnded) throw denied();
    await once(socket, "readable", { signal });
  }
}

// A sleeping server cannot authenticate a client. Only on this path, end
// TLS at the trusted gateway and request the password inside the tunnel.
// PostgreSQL still authenticates the client via SCRAM over the verified
// second TLS connection. No SQL, credential or startup option is logged.
export async function wakeHandshake(
  socket: Socket,
  context: SecureContext,
  signal: AbortSignal,
) {
  socket.write("S");
  const client = new TLSSocket(socket, {
    isServer: true,
    secureContext: context,
  });
  client.on("error", () => socket.destroy());
  client.once("close", () => socket.destroy());
  await once(client, "secure", { signal });
  const length = await readBytes(client, 4, signal);
  const size = length.readUInt32BE();
  if (size < 10 || size > 10000) throw denied();
  const body = await readBytes(client, size - 4, signal);
  if (body.readUInt32BE() !== 196608 || body.at(-1) !== 0 || body.at(-2) !== 0)
    throw denied();
  const fields = body.toString("utf8", 4, body.length - 2).split("\0");
  const params = new Map<string, string>();
  for (let index = 0; index < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (!key || value === undefined || params.has(key)) throw denied();
    params.set(key, value);
  }
  if (
    params.get("user") !== "nmt_consumer" ||
    params.get("database") !== "postgres" ||
    params.has("replication")
  )
    throw denied();
  client.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 3]));
  const header = await readBytes(client, 5, signal);
  // The provisioned consumer credential is always 32 hex-encoded bytes.
  if (header[0] !== 112 || header.readUInt32BE(1) !== 69) throw denied();
  const password = await readBytes(client, 65, signal);
  if (password[64] !== 0) {
    password.fill(0);
    throw denied();
  }
  return { client, password, startup: Buffer.concat([length, body]) };
}

export async function verifyCredentials(
  tx: Parameters<Parameters<typeof database.transaction>[0]>[0],
  target: DatabaseScope,
  volumeId: string,
  supplied: Buffer,
  root: SecretRoot["Service"],
  custody: SecretCustody["Service"],
) {
  const { ownerId, projectId, environmentId, serviceId } = target;
  const scope = { ownerId, projectId, environmentId, serviceId };
  for (const role of ["consumer", "admin"] as const) {
    const value = await postgresPassword(
      tx,
      scope,
      volumeId,
      role,
      root,
      custody,
    );
    const bytes = Redacted.value(value);
    try {
      if (
        role === "consumer" &&
        !timingSafeEqual(bytes, supplied.subarray(0, 64))
      )
        throw denied();
    } finally {
      bytes.fill(0);
      Redacted.wipeUnsafe(value);
    }
  }
}

export async function secureWriter(
  socket: Socket,
  serviceId: string,
  ca: Buffer,
  signal: AbortSignal,
) {
  socket.write(sslRequest);
  const reply = await readBytes(socket, 1, signal);
  if (reply[0] !== 83) throw denied();
  const upstream = connect({
    socket,
    ca,
    servername: `${serviceId}.postgres.internal`,
    rejectUnauthorized: true,
  });
  upstream.on("error", () => socket.destroy());
  upstream.once("close", () => socket.destroy());
  await once(upstream, "secureConnect", { signal });
  return upstream;
}
