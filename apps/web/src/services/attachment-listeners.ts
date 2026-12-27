import { once } from "node:events";
import { createServer as https } from "node:https";
import type { Server, Socket } from "node:net";
import { createServer as tls } from "node:tls";
import { privateNetwork } from "./private-network";
import { customerTunnel, hostedIngress } from "./hosted-ingress";

export type Certificate = { key: Buffer; cert: Buffer };
export type MutualTLS = Certificate & { ca: Buffer | Buffer[] };

// Only the private transport maps these ephemeral ports to an approved
// tunnel. Revocation also tears down in-flight handshakes and keep-alives.
export async function listenLoopback(
  server: Server,
  signal: AbortSignal,
  host: "127.0.0.1" | "::1" = "127.0.0.1",
  port = 0,
) {
  signal.throwIfAborted();
  const sockets = new Set<Socket>();
  server.maxConnections = 256;
  server.on("connection", (socket) => {
    if (signal.aborted) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  const close = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  server.once("close", () => signal.removeEventListener("abort", close));
  try {
    server.listen({ host, port, ipv6Only: host === "::1", exclusive: true });
    await once(server, "listening", { signal });
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== host)
      throw new Error("Private listener unavailable");
    return { host, port: address.port };
  } catch (error) {
    close();
    throw error;
  }
}

type Private = Parameters<typeof privateNetwork>;
export function listenPrivate(
  pool: Private[0],
  activation: Private[1],
  source: Private[2],
  targets: Private[3],
  destination: Parameters<ReturnType<typeof privateNetwork>>[1],
  identity: MutualTLS,
) {
  if (
    !activation.publicWorkloads ||
    !source.peer ||
    !targets.length ||
    targets.some((target) => !target.peer || target.signal.aborted)
  )
    throw new Error("Private attachment unavailable");
  const receive = privateNetwork(pool, activation, source, targets);
  const listener = tls(
    {
      key: identity.key,
      cert: identity.cert,
      ca: identity.ca,
      minVersion: "TLSv1.3",
      requestCert: true,
      rejectUnauthorized: true,
      handshakeTimeout: 5000,
    },
    (socket) => receive(socket, destination),
  );
  return listenLoopback(
    listener,
    source.signal,
    destination.address.includes(":") ? "::1" : "127.0.0.1",
  );
}

type Ingress = Parameters<typeof hostedIngress>;
export async function listenHosted(
  pool: Ingress[0],
  activation: Ingress[1],
  policy: Ingress[2],
  targets: Ingress[3],
  production: Ingress[4],
  identity: Certificate,
  signal: AbortSignal,
) {
  // Terminate TLS here. Even a loopback client cannot impersonate a proxy.
  const serve = hostedIngress(
    pool,
    activation,
    { ...policy, trustedProxies: [] },
    targets,
    production,
  );
  const server = https(
    {
      key: identity.key,
      cert: identity.cert,
      minVersion: "TLSv1.3",
      handshakeTimeout: 5000,
      headersTimeout: 5000,
      requestTimeout: 30000,
    },
    serve,
  );
  server.on("upgrade", (_request, socket) => socket.destroy());
  const address = await listenLoopback(server, signal);
  return {
    ...address,
    cloudflareRoute(hostname: string, tunnelId: string) {
      return customerTunnel(
        pool,
        activation,
        policy,
        targets,
        production,
        { ...address, cert: identity.cert, signal },
        hostname,
        tunnelId,
      );
    },
  };
}
