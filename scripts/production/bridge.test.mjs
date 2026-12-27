import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  assert.doesNotMatch(recipe, /uid=1000/);
});

const repository = "nmt-solutions/service-" + "a".repeat(64);
const digest = "sha256:" + "1".repeat(64);
const base = "https://ghcr.io/v2/" + repository + "/";

test("both broker pins match their offline image layouts", async () => {
  const installer = await readFile(
    new URL("./stage-builder.py", import.meta.url),
    "utf8",
  );
  for (const [name, image] of [
    ["APP_NODE", baseImage],
    ["JOB_NODE", jobBaseImage],
  ]) {
    const [layout, digest] = image.split("@");
    assert.equal(layout, "nmt-base");
    assert.ok(installer.includes(name + ': "' + digest + '"'));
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
