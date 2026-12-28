import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { sha256 } from "../src/services/publication/inspection";
import {
  pullManifest,
  registryClient,
} from "../src/services/publication/registry";
import { githubPackages } from "../src/services/registry-cleaner";

const partition = "9".repeat(64);
const image = "sha256:" + "a".repeat(64);
const target = { partition, image };
const base = "/orgs/nmt-solutions/packages/container/service-" + partition;

test("cleanup removes only the exact private, untagged version and verifies the deleted inventory after a lost reply", async () => {
  const secret = randomUUID();
  const version = {
    id: 432,
    name: image,
    url: "https://api.github.com" + base + "/versions/432",
    metadata: {
      package_type: "container",
      container: { tags: [] as string[] },
    },
  };
  let deleted = false;
  let visible = false;
  const collector = githubPackages(secret, async (input, init) => {
    const url = new URL(String(input));
    if (
      url.origin !== "https://api.github.com" ||
      new Headers(init?.headers).get("authorization") !== "Bearer " + secret ||
      init?.redirect !== "error"
    )
      return new Response(null, { status: 403 });
    if (url.pathname === base)
      return Response.json({
        name: "service-" + partition,
        package_type: "container",
        visibility: "private",
        owner: { login: "nmt-solutions" },
      });
    if (url.pathname === base + "/versions") {
      const removed = url.searchParams.get("state") === "deleted";
      if (removed) return Response.json(deleted && visible ? [version] : []);
      return Response.json(
        deleted
          ? []
          : [{ ...version, id: 23, name: "sha256:" + "b".repeat(64) }, version],
      );
    }
    if (url.pathname !== base + "/versions/432" || deleted)
      return new Response(null, { status: 404 });
    if (init?.method === "DELETE") {
      deleted = true;
      throw new Error("reply lost");
    }
    return Response.json(version);
  });
  const signal = AbortSignal.timeout(5000);
  assert.equal(await collector.locate(target, signal), 432);
  assert.equal(await collector.remove(target, 432, signal, true), "failed");
  assert.equal(deleted, false);
  version.metadata.container.tags.push("active");
  await assert.rejects(collector.locate(target, signal));
  version.metadata.container.tags.length = 0;
  assert.equal(await collector.remove(target, 432, signal), "uncertain");
  assert.equal(deleted, true);
  visible = true;
  assert.equal(await collector.remove(target, 432, signal, true), "removed");
});

test("a version from another package cannot authorize deletion even if its digest matches", async () => {
  let deleted = false;
  const collector = githubPackages(randomUUID(), async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "DELETE") deleted = true;
    if (url.pathname === base)
      return Response.json({
        name: "service-" + partition,
        package_type: "container",
        visibility: "private",
        owner: { login: "nmt-solutions" },
      });
    const item = {
      id: 75,
      name: image,
      url: "https://api.github.com/orgs/another/packages/container/foreign/versions/75",
      metadata: { package_type: "container", container: { tags: [] } },
    };
    return Response.json(url.pathname.endsWith("/versions") ? [item] : item);
  });
  assert.equal(
    await collector.remove(target, 75, AbortSignal.timeout(5000)),
    "uncertain",
  );
  assert.equal(deleted, false);
});

test("the publisher and execution reader refuse deletion and cross-repository requests even with a permissive transport", async () => {
  const url = new URL(
    "https://ghcr.io/v2/nmt-solutions/service-" +
      partition +
      "/manifests/" +
      image,
  );
  const transport = async () => new Response(null, { status: 200 });
  for (const role of ["publisher", "reader"] as const) {
    const request = registryClient(
      randomUUID(),
      AbortSignal.timeout(3000),
      transport,
      { partition, role },
    );
    assert.equal((await request(url, "GET")).status, 200);
    await assert.rejects(request(url, "DELETE"));
    await assert.rejects(
      request(
        new URL("https://ghcr.io/v2/another/repository/manifests/" + image),
        "GET",
      ),
    );
    if (role === "reader") await assert.rejects(request(url, "PUT"));
  }
});

test("execution delivery rejects substituted layers and output larger than the signed archive", async () => {
  const config = Buffer.from("{}");
  const layer = Buffer.from("content");
  const manifest = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: {
        digest: sha256(config),
        size: config.length,
        mediaType: "application/vnd.oci.image.config.v1+json",
      },
      layers: [
        {
          digest: sha256(layer),
          size: layer.length,
          mediaType: "application/vnd.oci.image.layer.v1.tar",
        },
        {
          digest: sha256(layer),
          size: layer.length,
          mediaType: "application/vnd.oci.image.layer.v1.tar",
        },
      ],
    }),
  );
  const bytes = manifest.length + config.length + layer.length;
  let supplied = layer;
  const pull = (limit: number) =>
    pullManifest(
      async (url) => {
        if (url.pathname.endsWith("/manifests/" + sha256(manifest)))
          return new Response(new Uint8Array(manifest));
        if (url.pathname.endsWith("/blobs/" + sha256(config)))
          return new Response(new Uint8Array(config));
        if (url.pathname.endsWith("/blobs/" + sha256(layer)))
          return new Response(new Uint8Array(supplied));
        return new Response(null, { status: 404 });
      },
      partition,
      sha256(manifest),
      limit,
    );
  assert.deepEqual((await pull(bytes)).blobs.get(sha256(layer)), layer);
  await assert.rejects(pull(bytes - 1));
  supplied = Buffer.from("changed");
  await assert.rejects(pull(bytes));
});
