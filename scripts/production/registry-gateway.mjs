import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const origin = "https://ghcr.io";
const manifestType = "application/vnd.oci.image.manifest.v1+json";
const validRepository = /^nmt-solutions\/service-[a-f0-9]{64}$/;
const handle = () => randomBytes(32).toString("hex");
const denied = () => new Error("Registry request denied");

export function gateway({ login, token }, request = fetch) {
  if (
    !/^[a-z0-9-]{1,39}$/i.test(login) ||
    typeof token !== "string" ||
    !token.trim()
  )
    throw denied();
  const grants = new Map();
  async function issue(repository, role, signal) {
    const now = Date.now();
    for (const [id, grant] of grants) if (grant.until <= now) grants.delete(id);
    if (
      !validRepository.test(repository) ||
      !["publisher", "reader"].includes(role) ||
      grants.size >= 64
    )
      throw denied();
    const url = new URL("/token", origin);
    const actions = role === "publisher" ? "pull,push" : "pull";
    url.searchParams.set("service", "ghcr.io");
    url.searchParams.set("scope", "repository:" + repository + ":" + actions);
    const result = await request(url, {
      headers: {
        Authorization:
          "Basic " + Buffer.from(login + ":" + token).toString("base64"),
      },
      signal,
      redirect: "error",
      cache: "no-store",
    });
    if (!result.ok) throw denied();
    const session = await result.json();
    if (typeof session.token !== "string" || !session.token) throw denied();
    // GHCR credentials can embed the original PAT. No upstream bearer or
    // signed upload location may leave this process.
    const id = handle();
    grants.set(id, {
      repository,
      role,
      bearer: session.token,
      until: now + 120000,
      uploads: new Map(),
    });
    return id;
  }
  async function route(req, res) {
    const { url, method } = req;
    const lifetime = new AbortController();
    res.on("close", () => lifetime.abort());
    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(60000),
    ]);
    res.setHeader("Cache-Control", "no-store");
    const match =
      /^\/grant\/(reader|publisher)\/(nmt-solutions\/service-[a-f0-9]{64})$/.exec(
        url,
      );
    if (method === "POST" && match) {
      res.end(await issue(match[2], match[1], signal));
      return;
    }
    const auth = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization);
    const grant = auth && grants.get(auth[1]);
    if (!grant || grant.until <= Date.now()) throw denied();
    const prefix = "/v2/" + grant.repository + "/";
    if (!url.startsWith(prefix)) throw denied();
    const path = url.slice(prefix.length);
    const manifest = /^manifests\/sha256:[a-f0-9]{64}$/.test(path);
    const blob = /^blobs\/sha256:[a-f0-9]{64}$/.test(path);
    const start = method === "POST" && path === "blobs/uploads/";
    const finish =
      /^blobs\/uploads\/([a-f0-9]{64})\?digest=sha256%3A([a-f0-9]{64})$/.exec(
        path,
      );
    const read = (method === "GET" || method === "HEAD") && (manifest || blob);
    if (
      !read &&
      (grant.role !== "publisher" ||
        !(start || (method === "PUT" && (manifest || finish))))
    )
      throw denied();
    let destination = new URL(url, origin);
    if (finish) {
      destination = grant.uploads.get(finish[1]);
      if (!destination) throw denied();
      grant.uploads.delete(finish[1]);
      destination.searchParams.set("digest", "sha256:" + finish[2]);
    }
    const headers = {
      Authorization: "Bearer " + grant.bearer,
      Accept: manifestType,
    };
    const options = {
      method,
      signal,
      headers,
      redirect: "manual",
      cache: "no-store",
    };
    if (method === "PUT") {
      const size = Number(req.headers["content-length"]);
      if (
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > (manifest ? 4194304 : 125829120)
      )
        throw denied();
      headers["Content-Length"] = String(size);
      headers["Content-Type"] = manifest
        ? manifestType
        : "application/octet-stream";
      options.duplex = "half";
      options.body = req;
    }
    let upstream = await request(destination, options);
    if (method === "GET" && blob && [302, 307].includes(upstream.status)) {
      const target = new URL(upstream.headers.get("location"));
      await upstream.body?.cancel();
      if (
        target.origin !== "https://pkg-containers.githubusercontent.com" ||
        target.username ||
        target.password ||
        target.hash
      )
        throw denied();
      // The signed CDN URL needs no Authorization header.
      upstream = await request(target, {
        signal,
        redirect: "error",
        cache: "no-store",
      });
    }
    if (start && upstream.status === 202) {
      const location = new URL(upstream.headers.get("location"), origin);
      // GHCR returns singular "upload" for the continuation URL.
      if (
        location.origin !== origin ||
        location.username ||
        location.password ||
        location.hash ||
        !location.pathname.startsWith(prefix) ||
        !/^blobs\/uploads?\/[A-Za-z0-9._=-]+$/.test(
          location.pathname.slice(prefix.length),
        ) ||
        grant.uploads.size >= 8
      )
        throw denied();
      const id = handle();
      grant.uploads.set(id, location);
      res.setHeader("Location", prefix + "blobs/uploads/" + id);
    }
    res.statusCode = upstream.status;
    const digest = upstream.headers.get("docker-content-digest");
    if (digest && /^sha256:[a-f0-9]{64}$/.test(digest))
      res.setHeader("docker-content-digest", digest);
    if (method === "GET" && upstream.status === 200 && upstream.body) {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } else {
      await upstream.body?.cancel();
      res.end();
    }
  }
  const server = createServer(
    { requestTimeout: 60000, headersTimeout: 5000 },
    (req, res) => {
      route(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(403).end();
      });
    },
  );
  server.maxConnections = 12;
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const file = join(process.env.CREDENTIALS_DIRECTORY, "ghcr-management.json");
  const server = gateway(JSON.parse(readFileSync(file, "utf8")));
  const socket = "/run/nmt-registry/access.sock";
  server.listen(socket);
  await once(server, "listening");
  await chmod(socket, 0o660);
}
