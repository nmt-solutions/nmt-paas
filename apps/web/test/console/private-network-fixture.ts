import { createConnection, createServer, type Socket } from "node:net";
import { once } from "node:events";
import { Pool } from "pg";
import {
  privateNetwork,
  type PrivateTarget,
} from "../../src/services/private-network";

async function listener(host: string, accept: (socket: Socket) => void) {
  const server = createServer(accept);
  server.listen({ host, port: 0, ipv6Only: host === "::1" });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing listener");
  }
  return {
    dial: () => createConnection({ host, port: address.port }),
    close: () => server.close(),
  };
}

export async function isolatedNetwork(
  databaseURL: string,
  activation: { publicWorkloads: boolean },
  scope: {
    ownerId: string;
    projectId: number;
    environmentId: string;
    serviceId: string;
  },
  target: { id: string; name: string; port: PrivateTarget["port"] },
  foreign?: { projectId: number; serviceId: string; environmentId: string },
) {
  const lifetime = new AbortController();
  const pool = new Pool({ connectionString: databaseURL });
  const accepted: string[] = [];
  function peer(socket: Socket) {
    socket.on("error", () => socket.destroy());
    socket.on("data", (data) => {
      accepted.push(data.toString());
      socket.write(target.name);
    });
  }
  const ipv4 = await listener("127.0.0.1", peer);
  const ipv6 = await listener("::1", peer);
  const foreignTraffic: string[] = [];
  function other(socket: Socket) {
    socket.on("error", () => socket.destroy());
    socket.on("data", (data) => {
      foreignTraffic.push(data.toString());
      socket.end("Other API");
    });
  }
  const other4 = await listener("127.0.0.1", other);
  const other6 = await listener("::1", other);

  const health = { ipv6: true };
  const targets: PrivateTarget[] = [
    {
      ...scope,
      serviceId: target.id,
      slot: 7,
      port: target.port,
      signal: lifetime.signal,
      open: (family) => {
        if (family === 6 && !health.ipv6) {
          throw new Error("IPv6 unavailable");
        }
        return family === 4 ? ipv4.dial() : ipv6.dial();
      },
    },
  ];
  if (foreign) {
    targets.push({
      ...scope,
      ...foreign,
      slot: 8,
      port: 8080,
      signal: lifetime.signal,
      open: (family) => (family === 4 ? other4.dial() : other6.dial()),
    });
  }
  const receive = privateNetwork(
    pool,
    activation,
    { ...scope, signal: lifetime.signal },
    targets,
  );

  // Only the packet metadata varies. Neither the requested address nor the
  // requested port is ever used to make a real network connection.
  async function send(
    address: string,
    port = 8080,
    ipv6 = address.includes(":"),
  ) {
    const host = ipv6 ? "::1" : "127.0.0.1";
    const ingress = await listener(host, (socket) =>
      receive(socket, { address, port }),
    );
    const client = ingress.dial();
    client.setTimeout(5000, () => client.destroy(new Error("Network timeout")));
    try {
      await once(client, "connect");
      return await new Promise<{ result: string; client: Socket }>(
        (resolve, reject) => {
          client.on("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "ECONNRESET") {
              reject(error);
            }
          });
          client.once("close", () => resolve({ result: "denied", client }));
          client.once("data", (reply) => {
            client.setTimeout(0);
            resolve({ result: reply.toString(), client });
          });
          client.write("stock");
        },
      );
    } finally {
      ingress.close();
    }
  }

  return {
    send,
    accepted,
    health,
    foreignTraffic,
    async checkForeignPeers() {
      for (const endpoint of [other4, other6]) {
        const socket = endpoint.dial();
        socket.write("ready");
        const [response] = await once(socket, "data");
        socket.destroy();
        if (response.toString() !== "Other API") {
          throw new Error("Unavailable peer");
        }
      }
    },
    async [Symbol.asyncDispose]() {
      lifetime.abort();
      ipv4.close();
      ipv6.close();
      other4.close();
      other6.close();
      await pool.end();
    },
  };
}
