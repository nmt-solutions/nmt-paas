import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateway } from "./registry-gateway.mjs";
import {
  registryAccess,
  receiveOutput,
  baseImage,
  jobBaseImage,
} from "./bridge.mjs";
import { writeRecipe } from "../../apps/web/src/services/publication/recipe.ts";
import images from "../../apps/web/src/config/node-images.json" with { type: "json" };
import {
  requestedNode,
  selectNode,
  stageNode,
  checkAdvisories,
  verifiedArchive,
} from "../../apps/web/src/services/publication/node-runtime.ts";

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
