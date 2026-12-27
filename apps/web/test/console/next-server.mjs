import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import process from "node:process";
import next from "next";
import { github } from "./github.fixture.mjs";

// Octokit uses the public GitHub origin. Resolve it entirely inside this process.
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.hostname === "api.github.com" &&
    url.pathname.startsWith("/orgs/nmt-solutions/packages/")
  ) {
    const { origin } = JSON.parse(readFileSync("registry.json", "utf8"));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error();
    return localFetch(origin + url.pathname + url.search, init);
  }
  if (url.href === "https://api.resend.com/emails") {
    const { port } = JSON.parse(readFileSync("notice-mail.json", "utf8"));
    return localFetch("http://127.0.0.1:" + port + "/emails", init);
  }
  if (
    url.hostname === "api.github.com" ||
    (url.hostname === "github.com" &&
      url.pathname === "/login/oauth/access_token")
  ) {
    return github(url, new Headers(init?.headers ?? input.headers));
  }
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error("The console fixture only permits loopback requests.");
  }
  return localFetch(input, init);
};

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
// Chromium can keep an existing EventSource open in offline emulation.
// Cut the real response socket without disturbing other console traffic.
const runStreams = new Map();
server.on("request", (request, response) => {
  if (!request.url?.startsWith("/api/jobs/runs/")) return;
  const path = request.url;
  runStreams.set(path, response);
  response.once("close", () => {
    if (runStreams.get(path) === response) runStreams.delete(path);
  });
});
process.on("message", ({ disconnectRun }) => {
  if (!disconnectRun) return;
  const response = runStreams.get("/api/jobs/runs/" + disconnectRun);
  response?.destroy();
  process.send(Boolean(response));
});
server.on("request", app.getRequestHandler());
process.send(origin);
