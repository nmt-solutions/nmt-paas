import { createServer } from "node:http";
import { once } from "node:events";
import process from "node:process";
import next from "next";

const hostname = "127.0.0.1";
const server = createServer();
server.listen(0, hostname);
await once(server, "listening");
const { port } = server.address();
// Next normalizes loopback URLs to localhost. Keep the callback on the cookie host.
const origin = `http://localhost:${port}`;
process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI = `${origin}/api/auth/callback`;

const app = next({
  dev: true,
  webpack: true,
  hostname,
  port,
  httpServer: server,
});

process.on("disconnect", async () => {
  server.close();
  server.closeAllConnections();
  await app.close();
  process.exit(0);
});

await app.prepare();
server.on("request", app.getRequestHandler());
process.send(origin);
