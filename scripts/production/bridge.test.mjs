import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { Duplex } from "node:stream";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateway } from "./registry-gateway.mjs";
import {
  registryAccess,
  serveBuild,
  receiveOutput,
  baseImage,
  jobBaseImage,
} from "./bridge.mjs";
import { writeRecipe } from "../../apps/web/src/services/publication/recipe.ts";
import { watchBuildLease } from "../../apps/web/src/services/publication/build-lease.ts";
import { stagePackages } from "../../apps/web/src/services/publication/npm-packages.ts";
import images from "../../apps/web/src/config/node-images.json" with { type: "json" };
import {
  requestedNode,
  selectNode,
  stageNode,
  checkAdvisories,
  verifiedArchive,
} from "../../apps/web/src/services/publication/node-runtime.ts";

function runningBuild(issued) {
  return {
    state: "running",
    pending: false,
    bootId: "guest",
    credentialId: "identity",
    leaseIssuedAt: issued,
    leaseExpiresAt: issued + 300_000,
    heartbeatAt: issued + 500,
  };
}

function leaseFixture(t, read, limit = 600_000) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  const lease = watchBuildLease(
    { issuedAt: 1_000, leaseExpiresAt: 301_000, expiresAt: 1_000 + limit },
    Date.now,
    read,
  );
  t.after(() => lease.close());
  return lease;
}

test("a confirmed renewal keeps a single build alive until its immutable limit", async (t) => {
  let reads = 0;
  const lease = leaseFixture(t, async () => {
    reads++;
    return runningBuild(Date.now() - 1_000);
  });
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_001);
  assert.equal(reads, 1);
  assert.equal(lease.signal.aborted, false);
  t.mock.timers.tick(238_999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 2);
  t.mock.timers.tick(60_999);
  assert.equal(lease.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(lease.signal.aborted, true);
});

test("an unconfirmed lease cannot extend a build", async (t) => {
  const lease = leaseFixture(t, async () => ({
    ...runningBuild(250_000),
    pending: true,
  }));
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  assert.equal(lease.signal.aborted, true);
});

test("a late response cannot bring an expired lease back", async (t) => {
  const reply = Promise.withResolvers();
  const lease = leaseFixture(t, () => reply.promise);
  t.mock.timers.tick(270_000);
  t.mock.timers.tick(30_000);
  assert.equal(lease.signal.aborted, true);
  reply.resolve(runningBuild(250_000));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lease.signal.aborted, true);
});

test("a changed guest cancels the transfer", async (t) => {
  const lease = leaseFixture(t, async () => ({
    ...runningBuild(250_000),
    guestChanged: true,
  }));
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lease.signal.aborted, true);
});

test("closing a completed build cancels all scheduled lease reads", async (t) => {
  let reads = 0;
  const lease = leaseFixture(t, async () => {
    reads++;
    throw Error();
  });
  await lease.close();
  t.mock.timers.tick(600_001);
  assert.equal(reads, 0);
});

test("a verified transfer crosses the first lease and still closes on cancellation", async (t) => {
  const lease = leaseFixture(t, async () => runningBuild(Date.now() - 1_000));
  const dir = await mkdtemp(join(tmpdir(), "lease-bridge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = {
    action: "start",
    workload: "build",
    executionId: randomUUID(),
    leaseExpiresAt: 301_000,
    expiresAt: 601_000,
    release: { archiveLimit: 1024, unpackedLimit: 1024 },
  };
  const ready = Promise.withResolvers();
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) {
      ready.resolve(JSON.parse(chunk.subarray(4).toString()));
      done();
    },
  });
  socket.setTimeout = () => socket;
  t.after(() => socket.destroy());
  const body = Buffer.from(JSON.stringify(scope));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  socket.push(Buffer.concat([header, body]));
  const controller = new AbortController();
  const work = serveBuild(socket, "fixture", async (input, peer) => {
    await peer.solve({
      scope: input,
      context: dir,
      secrets: dir,
      output: dir,
      signal: AbortSignal.any([controller.signal, lease.signal]),
    });
    throw Error("Expected cancellation");
  });
  const rejected = assert.rejects(work);
  assert.deepEqual(await ready.promise, { done: true });
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(30_001);
  assert.equal(socket.destroyed, false);
  controller.abort();
  await rejected;
  assert.equal(socket.destroyed, true);
});

function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

function guestChannel(t, workload = "backend") {
  const digest = (bytes) =>
    "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const data = Buffer.from("private image");
  const config = Buffer.from("config");
  const manifest = Buffer.from("verified manifest");
  const image = digest(manifest);
  const content = {
    image,
    manifest,
    blobs: new Map([
      [digest(config), config],
      [digest(data), data],
    ]),
  };
  const executionId = randomUUID();
  const scope = {
    action: "start",
    executionId,
    workload,
    expiresAt: Date.now() + 900_000,
    leaseExpiresAt: Date.now() + 300_000,
    release: { image, archiveLimit: 1024 },
  };
  const sent = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) {
      sent.push(Buffer.from(chunk));
      done();
    },
  });
  socket.setTimeout = () => socket;
  t.after(() => socket.destroy());
  socket.push(frame(scope));
  return { socket, sent, scope, content, config, data, image, executionId };
}

test("a guest must verify its own image before receiving runtime inputs", async (t) => {
  const { socket, sent, content, config, data, image, executionId } =
    guestChannel(t);
  const secret = Buffer.from("runtime-only");
  const inputs = new Map([["DATABASE_TOKEN", secret]]);
  await serveBuild(socket, "pinned", async (scope, peer) => {
    assert.equal(peer.publicKey, "pinned");
    const staging = peer.stage(scope, content);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sent, [
      frame({ executionId, image, size: content.manifest.length }),
      content.manifest,
      config,
      data,
    ]);
    socket.push(frame({ executionId, image }));
    await staging;
    socket.push(frame({ executionId, sealed: true }));
    await peer.seal(scope, inputs, peer.signal);
    return null;
  });
  assert.deepEqual(sent.slice(4), [
    frame({ name: "DATABASE_TOKEN", size: secret.length }),
    secret,
    frame({ done: true }),
    frame({ ready: true }),
  ]);
});

test("a different execution cannot acknowledge the image or obtain inputs", async (t) => {
  const { socket, sent, content, image } = guestChannel(t, "task-attempt");
  socket.push(frame({ executionId: randomUUID(), image }));
  await assert.rejects(
    serveBuild(socket, "pinned", async (scope, peer) => {
      await peer.stage(scope, content);
      await peer.seal(scope, new Map(), peer.signal);
    }),
  );
  assert.equal(sent.length, 4);
});

test("guest delivery rejects changed content, revoked inputs and missing confirmation", async (t) => {
  for (const failure of [
    "digest",
    "limit",
    "revoked",
    "seal",
    "invalid name",
    "duplicate",
  ]) {
    const { socket, sent, content, executionId, image } = guestChannel(
      t,
      "frontend",
    );
    socket.push(frame({ executionId, image }));
    socket.push(frame({ executionId, sealed: failure !== "seal" }));
    const abort = new AbortController();
    if (failure === "revoked") abort.abort();
    if (failure === "digest") content.manifest[0] ^= 1;
    if (failure === "limit") content.blobs.set(image, Buffer.alloc(2000));
    const inputs = new Map();
    if (failure === "invalid name")
      inputs.set("../data", Buffer.from("secret"));
    await assert.rejects(
      serveBuild(socket, "pinned", async (scope, peer) => {
        await peer.stage(scope, content);
        if (failure === "duplicate") await peer.stage(scope, content);
        await peer.seal(scope, inputs, abort.signal);
        return null;
      }),
    );
    assert.ok(!sent.some((chunk) => chunk.equals(frame({ ready: true }))));
    if (failure === "digest" || failure === "limit")
      assert.equal(sent.length, 0);
    if (failure === "invalid name" || failure === "revoked")
      assert.equal(sent.length, 4);
  }
});

test("a pending grant is retried and only a later acknowledged lease extends the deadline", async (t) => {
  let pending = true;
  const lease = leaseFixture(t, async () => ({
    ...runningBuild(250_000),
    pending,
  }));
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  pending = false;
  t.mock.timers.tick(5_000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(25_001);
  assert.equal(lease.signal.aborted, false);
});

test("loss of authority closes a running build without waiting for expiry", async (t) => {
  const lease = leaseFixture(t, async () => {
    throw Error("Revoked");
  });
  t.mock.timers.tick(270_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lease.signal.aborted, true);
});

test("a completed publication drains an outstanding check without losing the receipt", async (t) => {
  const read = Promise.withResolvers();
  const lease = leaseFixture(t, () => read.promise);
  t.mock.timers.tick(270_000);
  const closing = lease.close();
  read.reject(new Error("Already published"));
  await closing;
  assert.equal(lease.signal.aborted, false);
});

const packageBytes = Buffer.from("fixture tarball");
const packageHash = createHash("sha512").update(packageBytes).digest();
const tarball = {
  version: "1.2.3",
  resolved: "https://registry.npmjs.org/@org/module/-/module-1.2.3.tgz",
  integrity: "sha512-" + packageHash.toString("base64"),
};

async function packageContext(t, packages) {
  const context = await mkdtemp(join(tmpdir(), "npm-stage-"));
  t.after(() => rm(context, { recursive: true, force: true }));
  await mkdir(join(context, "source"));
  await writeFile(
    join(context, "source", "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": {}, ...packages } }),
  );
  return context;
}

test("verified packages are staged once and mounted outside the app and job layers", async (t) => {
  const context = await packageContext(t, {
    "node_modules/alias": tarball,
    "node_modules/parent/node_modules/@org/module": tarball,
    "node_modules/local": { resolved: "file:local.tgz" },
    "node_modules/workspace": { link: true, resolved: "packages/workspace" },
    "node_modules/parent/node_modules/bundled": { inBundle: true },
    "node_modules/mac": {
      optional: true,
      os: ["darwin"],
      resolved: "https://not-used.invalid",
    },
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push([url, options.redirect, options.credentials]);
    return new Response(packageBytes);
  });
  assert.equal(await stagePackages(context, AbortSignal.timeout(2000)), true);
  assert.deepEqual(requests, [[tarball.resolved, "error", "omit"]]);
  const hex = packageHash.toString("hex");
  const file = join(
    context,
    "npm",
    "_cacache",
    "content-v2",
    "sha512",
    hex.slice(0, 2),
    hex.slice(2, 4),
    hex.slice(4),
  );
  assert.deepEqual(await readFile(file), packageBytes);
  await writeRecipe(
    context,
    {},
    { baseImage, jobBaseImage },
    ["NMT_CANARY"],
    { modules: [] },
    undefined,
    true,
  );
  const recipe = await readFile(join(context, "Dockerfile"), "utf8");
  const [inputs, app] = recipe.split("\nFROM nmt-base\n");
  assert.ok(inputs.startsWith("FROM " + jobBaseImage + "\n"));
  assert.match(inputs, /FROM scratch AS npm-packages/);
  assert.match(inputs, /COPY --chown=1000:1000 npm\//);
  assert.doesNotMatch(app, /COPY .* npm\//);
  assert.match(
    app,
    /--mount=type=bind,from=npm-packages,[^\n]+target=\/tmp\/\.npm,rw .+npm ci --offline/,
  );
  assert.doesNotMatch(
    app.split("\n").find((line) => line.includes("discover.js")),
    /--mount/,
  );
});

test("reject the entire lock before requesting any untrusted or unpinned package", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response(packageBytes);
  });
  for (const changed of [
    { resolved: "http://registry.npmjs.org/foo/-/foo-1.2.3.tgz" },
    {
      resolved: "https://registry.npmjs.org@other.invalid/foo/-/foo-1.2.3.tgz",
    },
    { resolved: tarball.resolved + "?x=secret" },
    { resolved: tarball.resolved.replace("module/", "%2e%2e/") },
    { version: "1.2.4" },
    {
      version: " 1.2.3",
      resolved: tarball.resolved.replace("1.2.3", " 1.2.3"),
    },
    { integrity: "sha1-invalid" },
    { integrity: undefined },
  ]) {
    const context = await packageContext(t, {
      "node_modules/ok": tarball,
      "node_modules/x": { ...tarball, ...changed },
    });
    await assert.rejects(stagePackages(context, AbortSignal.timeout(2000)));
  }
  assert.equal(requests, 0);
});

test("shrinkwrap takes precedence and local-only projects need no download", async (t) => {
  const context = await packageContext(t, { "node_modules/x": tarball });
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected network");
  });
  await writeFile(
    join(context, "source", "npm-shrinkwrap.json"),
    JSON.stringify({
      lockfileVersion: 2,
      packages: {
        "": {},
        "node_modules/local": { resolved: "file:local.tgz" },
      },
    }),
  );
  assert.equal(await stagePackages(context, AbortSignal.timeout(2000)), false);
  await rm(join(context, "source", "package-lock.json"));
  await rm(join(context, "source", "npm-shrinkwrap.json"));
  assert.equal(await stagePackages(context, AbortSignal.timeout(2000)), false);
});

test("deny changed tarballs, redirects, oversized responses and aborted staging", async (t) => {
  const context = await packageContext(t, { "node_modules/x": tarball });
  const responses = [
    new Response("different"),
    Response.redirect("https://example.org/"),
    new Response(packageBytes, { headers: { "Content-Length": "999999999" } }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  for (let i = 0; i < 3; i++) {
    await assert.rejects(stagePackages(context, AbortSignal.timeout(2000)));
  }
  await assert.rejects(stagePackages(context, AbortSignal.abort()));
  await assert.rejects(lstat(join(context, "npm")), { code: "ENOENT" });
});

test("a bad package cancels its siblings before the context can be discarded", async (t) => {
  const context = await packageContext(t, {
    "node_modules/one": tarball,
    "node_modules/two": {
      ...tarball,
      resolved: "https://registry.npmjs.org/two/-/two-1.2.3.tgz",
      integrity:
        "sha512-" + createHash("sha512").update("other").digest("base64"),
    },
  });
  let finished = false;
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (url === tarball.resolved) return new Response("changed");
    await once(signal, "abort");
    await new Promise((resolve) => setImmediate(resolve));
    finished = true;
    throw Error("cancelled");
  });
  await assert.rejects(stagePackages(context, AbortSignal.timeout(2000)));
  assert.equal(finished, true);
});

test("source override, .node-version, .nvmrc and engines.node take priority in that order", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "node-source-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await requestedNode(dir), undefined);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ engines: { node: ">=20 <24" } }),
  );
  assert.equal(await requestedNode(dir), ">=20 <24");
  await writeFile(join(dir, ".nvmrc"), "lts/*\n");
  assert.equal(await requestedNode(dir), "lts/*");
  await writeFile(join(dir, ".node-version"), "v22.12.0\r\n");
  assert.equal(await requestedNode(dir), "v22.12.0");
  assert.equal(await requestedNode(dir, "20"), "20");
  for (const value of [
    "",
    "../bin/node",
    "22\nRUN something",
    "x".repeat(129),
  ]) {
    await writeFile(join(dir, ".node-version"), value);
    await assert.rejects(requestedNode(dir));
  }
});

test("version selection considers Linux releases only and never substitutes a different major or patch", () => {
  const releases = [
    { version: "v24.1.0", lts: "Krypton", files: ["linux-x64"] },
    { version: "v22.4.1", lts: "Jod", files: ["linux-x64"] },
    { version: "v22.5.1", lts: "Jod", files: ["linux-x64"] },
    { version: "v22.6.0", lts: "Jod", files: ["win-x64"] },
    { version: "v25.0.0", lts: false, files: ["linux-x64"] },
  ];
  for (const [range, version] of [
    ["22", "22.5.1"],
    ["22.x", "22.5.1"],
    ["v22.4.1", "22.4.1"],
    [">=20 <24", "22.5.1"],
    ["lts/*", "24.1.0"],
    ["node", "25.0.0"],
  ]) {
    assert.equal(selectNode(range, releases), version);
  }
  for (const range of ["22.6.0", "22.4.2", "19", "../../x", "24\nRUN id"]) {
    assert.throws(() => selectNode(range, releases));
  }
  const high = { severity: "high", vulnerable: "22.x", patched: "^22.5.0" };
  assert.throws(() => checkAdvisories("22.4.1", [high]));
  checkAdvisories("22.5.1", [high]);
  assert.throws(() => checkAdvisories("22.5.1", []));
});

test("a failed version lookup never falls back or follows a redirect", async (t) => {
  const context = await mkdtemp(join(tmpdir(), "node-selection-"));
  t.after(() => rm(context, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({
      url,
      redirect: options.redirect,
      credentials: options.credentials,
    });
    return Response.redirect("https://example.com/foreign");
  });
  assert.equal(
    await stageNode(context, images.defaultVersion, signal),
    undefined,
  );
  await assert.rejects(stageNode(context, "22", signal));
  assert.deepEqual(calls, [
    {
      url: "https://nodejs.org/dist/index.json",
      redirect: "error",
      credentials: "omit",
    },
  ]);
});

test("a valid signature alone cannot authorize another archive or changed bytes", () => {
  const name = "node-v22.5.1-linux-x64.tar.gz";
  const hash =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const sums = hash + "  " + name + "\n";
  assert.equal(verifiedArchive(sums, name, Buffer.from("abc")), hash);
  assert.throws(() => verifiedArchive(sums, name, Buffer.from("abcd")));
  assert.throws(() =>
    verifiedArchive(sums, name + ".other", Buffer.from("abc")),
  );
  assert.throws(() => verifiedArchive(sums + sums, name, Buffer.from("abc")));
});

test("a selected distribution is installed before app or job commands and is used for discovery", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "node-recipe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const job of [undefined, { modules: [] }]) {
    const context = join(dir, job ? "job" : "app");
    await mkdir(context);
    await writeRecipe(
      context,
      {},
      { baseImage, jobBaseImage },
      ["NMT_CANARY"],
      job,
      { version: "22.5.1", digest: "a".repeat(64) },
    );
    const recipe = await readFile(join(context, "Dockerfile"), "utf8");
    assert.match(recipe, /^FROM nmt-base@sha256:[a-f0-9]{64}\n/);
    assert.ok(recipe.includes("process.versions.node!=='22.5.1'"));
    assert.ok(recipe.includes("--chmod=0555 node /usr/local/bin/node"));
    assert.ok(recipe.indexOf("/usr/local/") < recipe.indexOf("npm ci"));
    assert.equal(recipe.match(/id=NMT_CANARY,uid=1000/g)?.length, 2);
    assert.ok(!recipe.includes("https:"));
    assert.ok(!recipe.includes("USER root"));
  }
});

test("app builds use the scanned base and mount inputs for the build user", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "app-recipe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRecipe(dir, {}, { baseImage, jobBaseImage }, ["NMT_CANARY"]);
  const recipe = await readFile(join(dir, "Dockerfile"), "utf8");
  assert.ok(recipe.startsWith("FROM " + baseImage + "\n"));
  assert.notEqual(baseImage, jobBaseImage);
  assert.match(recipe, /USER 1000:1000\n/);
  assert.match(recipe, /COPY --chown=1000:1000 source\/ \/app\//);
  assert.equal(recipe.match(/id=NMT_CANARY,uid=1000/g)?.length, 2);
  assert.match(recipe, /npm ci --offline/);
  assert.match(recipe, /npm run build/);
  assert.match(await readFile(join(dir, "entry"), "utf8"), /npm start/);
});

test("job builds retain their separate SDK base and discovery step", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "job-recipe-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeRecipe(dir, {}, { baseImage, jobBaseImage }, ["NMT_CANARY"], {
    modules: [],
  });
  const recipe = await readFile(join(dir, "Dockerfile"), "utf8");
  assert.ok(recipe.startsWith("FROM " + jobBaseImage + "\n"));
  assert.match(recipe, /npm run build --if-present/);
  assert.match(recipe, /discover\.js/);
  assert.match(
    recipe,
    /COPY --chown=1000:1000 --chmod=0400 modules\.json \/nmt\/modules\.json/,
  );
  assert.match(recipe, /USER 1000:1000\n/);
  assert.match(recipe, /COPY --chown=1000:1000 source\/ \/app\//);
  assert.equal(recipe.match(/id=NMT_CANARY,uid=1000/g)?.length, 2);
  const discovery = recipe.trim().split("\n").at(-1);
  assert.match(discovery, /"\/usr\/local\/bin\/node"/);
  assert.doesNotMatch(discovery, /secret/);
});

const repository = "nmt-solutions/service-" + "a".repeat(64);
const digest = "sha256:" + "1".repeat(64);
const base = "https://ghcr.io/v2/" + repository + "/";

test("all broker pins match their offline image layouts", async () => {
  const installer = await readFile(
    new URL("./stage-builder.py", import.meta.url),
    "utf8",
  );
  for (const [name, image] of [
    ["APP_PIN", baseImage],
    ["JOB_PIN", jobBaseImage],
    ["RUNTIME_PIN", images.runtimeBase],
  ]) {
    const [layout, digest] = image.split("@");
    assert.equal(layout, "nmt-base");
    assert.ok(installer.includes(name + ' = "' + digest + '"'));
  }
});

async function gatewayFixture(t, request) {
  const path =
    process.platform === "win32"
      ? "\\\\.\\pipe\\nmt-" + randomUUID()
      : join(tmpdir(), randomUUID());
  const server = gateway(
    { login: "fixture", token: "management-secret" },
    async (url, options) => {
      if (url.pathname === "/token") {
        assert.equal(options.redirect, "error");
        return Response.json({ token: "upstream-only" });
      }
      return request(url, options);
    },
  );
  server.listen(path);
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = registryAccess(path);
  const signal = AbortSignal.timeout(4000);
  const reader = await client.pullToken(repository, signal);
  const publisher = await client.publishToken(repository, signal);
  for (const grant of [reader, publisher])
    assert.match(grant, /^[a-f0-9]{64}$/);
  function exchange(id, method, path) {
    return client.registryRequest(new URL(path, base), {
      signal,
      method,
      headers: { Authorization: "Bearer " + id },
    });
  }
  return { exchange, reader, publisher };
}

test("Registry keeps provider credentials and upload URLs inside the gateway", async (t) => {
  let requests = 0;
  const { exchange, reader, publisher } = await gatewayFixture(
    t,
    async (url, options) => {
      requests++;
      assert.equal(options.headers.Authorization, "Bearer upstream-only");
      return new Response(null, {
        status: 202,
        headers: { location: base + "blobs/upload/session?state=private" },
      });
    },
  );
  const response = await exchange(publisher, "POST", "blobs/uploads/");
  assert.match(
    response.headers.get("location"),
    /^\/v2\/nmt-solutions\/service-a{64}\/blobs\/uploads\/[a-f0-9]{64}$/,
  );
  for (const [method, path] of [
    ["POST", "blobs/uploads/"],
    ["DELETE", "manifests/" + digest],
    ["GET", "/v2/nmt-solutions/service-" + "b".repeat(64) + "/blobs/" + digest],
    ["GET", "manifests/latest"],
    ["GET", "manifests/" + digest + "?unexpected"],
  ]) {
    await assert.rejects(exchange(reader, method, path));
  }
  await assert.rejects(exchange(publisher, "DELETE", "manifests/" + digest));
  assert.equal(requests, 1);
});

test("Blob downloads drop credentials at the exact GitHub CDN boundary", async (t) => {
  let redirect = "https://example.org/untrusted";
  const { exchange, reader } = await gatewayFixture(t, async (url, options) => {
    if (url.origin === "https://ghcr.io")
      return new Response(null, {
        status: 307,
        headers: { location: redirect },
      });
    assert.equal(url.origin, "https://pkg-containers.githubusercontent.com");
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, "error");
    return new Response("blob");
  });
  await assert.rejects(exchange(reader, "GET", "blobs/" + digest));
  redirect = "https://pkg-containers.githubusercontent.com/content";
  assert.equal(
    await (await exchange(reader, "GET", "blobs/" + digest)).text(),
    "blob",
  );
});

test("Sealed outputs require a unique image and a bounded cache inside the private root", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "nmt-bridge-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const archive = { name: "export.oci", size: 7 };
  const cache = { name: "cache/blobs/sha256/value", size: 4 };
  async function transfer(...messages) {
    const root = await mkdtemp(join(directory, "case-"));
    await receiveOutput(
      {
        async metadata() {
          return messages.shift() ?? { done: true };
        },
        async read(count) {
          return Buffer.alloc(count, 42);
        },
      },
      root,
      { archiveLimit: 7, unpackedLimit: 4 },
    );
    return root;
  }
  const root = await transfer(archive, cache);
  assert.equal((await readFile(join(root, cache.name))).length, 4);
  await assert.rejects(transfer(archive));
  await assert.rejects(transfer(cache));
  await assert.rejects(transfer(archive, archive, cache));
  await assert.rejects(transfer(archive, { ...cache, size: 5 }));
  await assert.rejects(
    transfer(archive, { ...cache, name: "cache/../../escape" }),
  );
  await assert.rejects(
    transfer(archive, { ...cache, name: "cache/..\\escape" }),
  );
});
