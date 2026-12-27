import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { chmod, mkdir, open, readdir, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { request } from "node:http";
import { Readable } from "node:stream";

export const baseImage =
  "nmt-base@sha256:e6f781f824f86c85afad5476484ebd937cdf75be32b2528aaf868982e9c16269";
// Pre-staged defaults for sources with no version preference.
export const jobBaseImage =
  "nmt-base@sha256:7e364356df6cc2b8ffe79072a584608317a1330f538b533bf130490f281eaccd";
const socketPath = "/run/nmt-link/bridge.sock";
const unavailable = () => new Error("Private release connection unavailable");

function credential(name) {
  return readFileSync(
    join(process.env.CREDENTIALS_DIRECTORY, name),
    "utf8",
  ).trim();
}

export function registryAccess(socketPath = "/run/nmt-registry/access.sock") {
  function local(path, { method, headers, signal, body }) {
    return new Promise((resolve, reject) => {
      const client = request(
        { socketPath, path, method, signal, headers, agent: false },
        (response) => {
          const status = response.statusCode;
          if (!status || status < 200 || (status >= 300 && status !== 404)) {
            response.resume();
            reject(unavailable());
            return;
          }
          const empty = method === "HEAD" || status === 204;
          if (empty) response.resume();
          resolve(
            new Response(empty ? null : Readable.toWeb(response), {
              status,
              headers: response.headers,
            }),
          );
        },
      );
      client.on("error", () => reject(unavailable()));
      client.end(body);
    });
  }
  async function grant(repository, role, signal) {
    if (!/^nmt-solutions\/service-[a-f0-9]{64}$/.test(repository))
      throw unavailable();
    const response = await local("/grant/" + role + "/" + repository, {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    const id = await response.text();
    if (!/^[a-f0-9]{64}$/.test(id)) throw unavailable();
    return id;
  }
  return {
    publishToken: (repository, signal) =>
      grant(repository, "publisher", signal),
    pullToken: (repository, signal) => grant(repository, "reader", signal),
    registryRequest(url, options) {
      if (url.origin !== "https://ghcr.io" || !url.pathname.startsWith("/v2/"))
        throw unavailable();
      return local(url.pathname + url.search, options);
    },
  };
}

// One SSH channel per execution. The root-managed forced command can only
// connect to this Unix socket. The peer key is never supplied on the wire.
async function send(socket, bytes) {
  // A closed peer can disappear before drain. Wait for completion or an
  // error for this exact chunk, including during lease cancellation.
  await new Promise((resolve, reject) => {
    socket.write(bytes, (error) => {
      if (error) reject(unavailable());
      else resolve();
    });
  });
}
async function header(socket, metadata) {
  const body = Buffer.from(JSON.stringify(metadata));
  if (body.length > 8192) throw unavailable();
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  await send(socket, Buffer.concat([size, body]));
}
function receiver(socket) {
  const stream = socket[Symbol.asyncIterator]();
  let chunk = Buffer.alloc(0);
  async function read(count) {
    const bytes = Buffer.alloc(count);
    let offset = 0;
    while (offset < count) {
      if (!chunk.length) {
        const next = await stream.next();
        if (next.done) throw unavailable();
        chunk = next.value;
      }
      const used = chunk.copy(bytes, offset);
      chunk = chunk.subarray(used);
      offset += used;
    }
    return bytes;
  }
  async function metadata() {
    const length = (await read(4)).readUInt32BE();
    if (!length || length > 8192) throw unavailable();
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await read(length)),
    );
  }
  return { read, metadata };
}

async function sendTree(socket, directory, prefix) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    const name = prefix + "/" + entry.name;
    if (entry.isDirectory()) {
      await sendTree(socket, file, name);
      continue;
    }
    if (!entry.isFile()) throw unavailable();
    const info = await stat(file);
    await header(socket, {
      name,
      size: info.size,
      executable: Boolean(info.mode & 0o111),
    });
    for await (const chunk of createReadStream(file)) await send(socket, chunk);
  }
}

// Accept only one measured archive and a sealed tree of regular cache files.
// The destination is newly created by the broker and inaccessible to the VM.
export async function receiveOutput(reader, root, limits) {
  let remaining = Math.min(limits.unpackedLimit, 160 * 1024 * 1024);
  let count = 0;
  let archive = false;
  let cache = false;
  for (;;) {
    const { name, size, done } = await reader.metadata();
    if (done === true) {
      if (!archive || !cache) throw unavailable();
      return;
    }
    if (
      typeof name !== "string" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      ++count > 100000
    )
      throw unavailable();
    if (name === "export.oci") {
      if (
        archive ||
        size === 0 ||
        size > Math.min(limits.archiveLimit, 120 * 1024 * 1024)
      )
        throw unavailable();
      archive = true;
    } else {
      const parts = name.split("/");
      if (
        parts.shift() !== "cache" ||
        !parts.length ||
        parts.length > 128 ||
        parts.some(
          (part) =>
            !part ||
            part === "." ||
            part === ".." ||
            !/^[A-Za-z0-9._-]{1,255}$/.test(part),
        )
      )
        throw unavailable();
      remaining -= size;
      if (remaining < 0) throw unavailable();
      cache ||= size > 0;
    }
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const file = await open(path, "wx", 0o600);
    try {
      let left = size;
      while (left) {
        const bytes = await reader.read(Math.min(left, 65536));
        await file.writeFile(bytes);
        left -= bytes.length;
      }
    } finally {
      await file.close();
    }
  }
}

function checkedImage(scope, content) {
  const { image, manifest, blobs } = content;
  const limit = scope.release.archiveLimit;
  if (
    image !== scope.release.image ||
    !Number.isSafeInteger(limit) ||
    limit <= 0 ||
    manifest.length > 4 * 1024 * 1024 ||
    blobs.size < 2 ||
    blobs.size > 129
  )
    throw unavailable();

  let remaining = limit;
  function check(digest, bytes) {
    if (
      !Buffer.isBuffer(bytes) ||
      !bytes.length ||
      bytes.length > remaining ||
      "sha256:" + createHash("sha256").update(bytes).digest("hex") !== digest
    )
      throw unavailable();
    remaining -= bytes.length;
  }
  check(image, manifest);
  for (const [digest, bytes] of blobs) check(digest, bytes);
}

// The forced SSH command authenticates the node. Only the private broker
// can authorize its assignment, pull an image or consume the input grant.
async function serveGuest(socket, reader, scope, publicKey, prepare, signal) {
  const {
    executionId,
    release: { image },
  } = scope;
  if (
    !["backend", "frontend", "task-attempt", "customer-hook-attempt"].includes(
      scope.workload,
    ) ||
    !/^[a-f0-9-]{36}$/.test(executionId) ||
    !/^sha256:[a-f0-9]{64}$/.test(image)
  )
    throw unavailable();

  let state = "pending";
  const stop = () => socket.destroy();
  await prepare(scope, {
    publicKey,
    signal,
    async stage(verified, content) {
      signal.throwIfAborted();
      if (state !== "pending" || !isDeepStrictEqual(scope, verified))
        throw unavailable();
      state = "sending";
      checkedImage(scope, content);
      await header(socket, {
        executionId,
        image,
        size: content.manifest.length,
      });
      await send(socket, content.manifest);
      // pullManifest inserts the config and each unique layer in descriptor
      // order. No path, registry URL or bearer travels with the bytes.
      for (const bytes of content.blobs.values()) await send(socket, bytes);
      const response = await reader.metadata();
      if (!isDeepStrictEqual(response, { executionId, image }))
        throw unavailable();
      state = "staged";
    },
    async seal(verified, inputs, abort) {
      signal.throwIfAborted();
      abort.throwIfAborted();
      if (
        state !== "staged" ||
        !isDeepStrictEqual(scope, verified) ||
        inputs.size > 256
      )
        throw unavailable();
      state = "sealing";
      abort.addEventListener("abort", stop, { once: true });
      try {
        let remaining = 4 * 1024 * 1024;
        for (const [name, bytes] of inputs) {
          if (
            !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ||
            !Buffer.isBuffer(bytes) ||
            bytes.length < 1 ||
            bytes.length > 65536 ||
            bytes.length > remaining
          )
            throw unavailable();
          remaining -= bytes.length;
        }
        for (const [name, bytes] of inputs) {
          abort.throwIfAborted();
          await header(socket, { name, size: bytes.length });
          await send(socket, bytes);
        }
        await header(socket, { done: true });
        const response = await reader.metadata();
        abort.throwIfAborted();
        if (!isDeepStrictEqual(response, { executionId, sealed: true }))
          throw unavailable();
        state = "sealed";
      } finally {
        abort.removeEventListener("abort", stop);
      }
    },
  });
  signal.throwIfAborted();
  if (state !== "sealed") throw unavailable();
  await header(socket, { ready: true });
  socket.end();
}

export async function serveBuild(socket, publicKey, prepare) {
  const reader = receiver(socket);
  const life = new AbortController();
  const stop = () => socket.destroy();
  socket.once("close", () => life.abort());
  socket.on("error", stop);
  socket.setTimeout(10000, stop);
  const scope = await reader.metadata();
  if (scope?.action !== "start" || !scope.release) throw unavailable();
  const ttl = Math.min(scope.expiresAt, scope.leaseExpiresAt) - Date.now();
  if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 2700000)
    throw unavailable();
  let timer = setTimeout(stop, ttl);
  let transfer;
  socket.setTimeout(0);
  try {
    if (scope.workload !== "build") {
      return await serveGuest(
        socket,
        reader,
        scope,
        publicKey,
        prepare,
        life.signal,
      );
    }
    const receipt = await prepare(scope, {
      publicKey,
      signal: life.signal,
      async solve({ context, secrets, output, signal, scope: verified }) {
        signal.throwIfAborted();
        if (transfer || socket.destroyed) throw unavailable();
        // Only the local manager can supply an authenticated handoff.
        // Its signal follows confirmed leases through publication. Keep
        // the plan cutoff here too, independent of the manager's timer.
        if (verified) {
          const remaining = verified.expiresAt - Date.now();
          if (
            verified.executionId !== scope.executionId ||
            verified.expiresAt !== scope.expiresAt ||
            !Number.isSafeInteger(remaining) ||
            remaining <= 0 ||
            remaining > 2_700_000
          )
            throw unavailable();
          clearTimeout(timer);
          timer = setTimeout(stop, remaining);
        }
        transfer = signal;
        signal.addEventListener("abort", stop, { once: true });
        await sendTree(socket, context, "context");
        await sendTree(socket, secrets, "secrets");
        await header(socket, { done: true });
        await receiveOutput(reader, output, scope.release);
      },
    });
    transfer?.throwIfAborted();
    if (!receipt) throw unavailable();
    await header(socket, { receipt });
    socket.end();
  } finally {
    transfer?.removeEventListener("abort", stop);
    clearTimeout(timer);
  }
}

export function listener(publicKey, path = socketPath) {
  if (!/^[a-f0-9]{64}$/.test(publicKey)) throw unavailable();
  const jobs = new Set();
  const sockets = new Set();
  const finished = new AbortController();
  const server = createServer();
  server.maxConnections = 1;
  return {
    async attach(prepare) {
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        const job = serveBuild(socket, publicKey, prepare).catch(() =>
          socket.destroy(),
        );
        socket.once("close", () => finished.abort());
        jobs.add(job);
        job.finally(() => jobs.delete(job));
      });
      server.listen(path);
      await once(server, "listening");
      await chmod(path, 0o660);
    },
    async finished(signal) {
      if (!finished.signal.aborted)
        await once(finished.signal, "abort", { signal });
    },
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
      await Promise.allSettled(jobs);
    },
  };
}

export async function connect() {
  const link = listener(credential("node-receipt.pub"));
  const access = registryAccess();
  return { baseImage, jobBaseImage, ...link, ...access };
}
