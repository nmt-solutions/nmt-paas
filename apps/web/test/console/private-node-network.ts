import { once } from "node:events";
import * as tls from "node:tls";
import { Pool } from "pg";
import { privateNetwork } from "../../src/services/private-network";
import { domainTLS } from "./domain-tls";

type Peer = {
  nodeId: string;
  executionId: string;
  bootId: string;
  generation: number;
  serviceId: string;
};

// Both legs terminate outside the synthetic guest. The TLS trust store
// includes a second valid identity to test a cross-connected tunnel.
export async function privateNodeNetwork(
  databaseURL: string,
  scope: { ownerId: string; projectId: number; environmentId: string },
  source: Peer,
  target: Peer,
) {
  const pool = new Pool({ connectionString: databaseURL });
  const lifetime = new AbortController();
  const shared = { ...scope, signal: lifetime.signal };
  const name = (peer: Peer) =>
    peer.executionId + "." + peer.nodeId + ".nmt.internal";
  const a = domainTLS(["source.test", name(source)]);
  const b = domainTLS(["backend.test", name(target)]);
  const other = domainTLS(["backend.test", "wrong.nmt.internal"]);
  const gateway = domainTLS(["gateway.test"]);
  const accepted: string[] = [];
  const wrong = { source: false, target: false };
  const listeners: tls.Server[] = [];
  async function listen(
    host: string,
    credentials: typeof a,
    ca: Buffer[],
    accept: (socket: tls.TLSSocket) => void,
  ) {
    const server = tls.createServer(
      {
        ...credentials,
        ca,
        minVersion: "TLSv1.3",
        requestCert: true,
        rejectUnauthorized: true,
      },
      accept,
    );
    listeners.push(server);
    server.listen({ host, port: 0, ipv6Only: host === "::1" });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing TLS listener");
    return { host, port: address.port };
  }
  function backend(socket: tls.TLSSocket) {
    socket.on("error", () => socket.destroy());
    socket.on("data", (bytes) => {
      accepted.push(bytes.toString());
      socket.write("ok");
    });
  }
  const v4 = await listen("127.0.0.1", b, [gateway.cert], backend);
  const v6 = await listen("::1", b, [gateway.cert], backend);
  const foreign = await listen("::1", other, [gateway.cert], backend);
  const receive = privateNetwork(
    pool,
    { publicWorkloads: true },
    { ...shared, serviceId: source.serviceId, peer: source },
    [
      {
        ...shared,
        serviceId: target.serviceId,
        peer: target,
        slot: 7,
        port: 8080,
        open: (family) =>
          tls.connect({
            ...(family === 4 ? v4 : wrong.target ? foreign : v6),
            ...gateway,
            servername: "backend.test",
            ca: [b.cert, other.cert],
            minVersion: "TLSv1.3",
          }),
      },
    ],
  );
  const entry = await listen(
    "127.0.0.1",
    gateway,
    [a.cert, other.cert],
    (socket) => receive(socket, { address: "10.231.0.7", port: 8080 }),
  );
  return {
    wrong,
    accepted,
    async send() {
      const client = tls.connect({
        ...entry,
        ...(wrong.source ? other : a),
        servername: "gateway.test",
        ca: gateway.cert,
        minVersion: "TLSv1.3",
      });
      client.setTimeout(5000, () =>
        client.destroy(new Error("TLS test timed out")),
      );
      await once(client, "secureConnect");
      return new Promise<{ result: string; client: tls.TLSSocket }>(
        (resolve, reject) => {
          client.on("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "ECONNRESET") reject(error);
          });
          client.once("close", () => resolve({ result: "denied", client }));
          client.once("data", (data) =>
            resolve({ result: data.toString(), client }),
          );
          client.write("stock");
        },
      );
    },
    async [Symbol.asyncDispose]() {
      lifetime.abort();
      for (const listener of listeners) listener.close();
      await pool.end();
    },
  };
}
