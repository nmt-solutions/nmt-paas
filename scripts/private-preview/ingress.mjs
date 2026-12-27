import { createServer, request } from "node:http";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const directory = join(homedir(), ".local/share/nmt-preview/private");
const apps = JSON.parse(readFileSync(join(directory, "apps.json"), "utf8"));
for (const [name, { port }] of Object.entries(apps)) {
  if (
    !/^[a-z][a-z0-9-]{0,39}$/.test(name) ||
    !Number.isInteger(port) ||
    port < 18100 ||
    port > 18199
  )
    throw Error("Invalid approved route");
  const server = createServer((incoming, outgoing) => {
    if (
      !incoming.url.startsWith("/") ||
      incoming.headers.host !== "127.0.0.1:" + port
    ) {
      outgoing.writeHead(400).end();
      return;
    }
    const upstream = request(
      {
        host: "127.0.0.1",
        port: 18280,
        path: incoming.url,
        method: incoming.method,
        headers: {
          ...incoming.headers,
          host: name + ".preview.internal",
          connection: "close",
        },
        timeout: 30000,
      },
      (response) => {
        outgoing.writeHead(response.statusCode, response.headers);
        response.on("error", () => outgoing.destroy());
        response.pipe(outgoing);
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    outgoing.on("close", () => upstream.destroy());
    incoming.on("error", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  server.maxConnections = 64;
  server.listen(port, "127.0.0.1");
}
