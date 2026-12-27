import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { archive, exportImage } from "../test/release-archive";
import { localRegistry } from "../test/release-registry";
import {
  extractSource,
  readArchive,
} from "../src/services/publication/archive";
import {
  inspectOutput,
  scannerLayout,
} from "../src/services/publication/inspection";
import { publishManifest } from "../src/services/publication/registry";
import { fetchCommit } from "../src/services/publication/source";
import { scanRelease } from "../src/services/publication/scanner";

test("only image metadata allows Debian architecture suffixes", async () => {
  const name = "var/lib/dpkg/info/libatomic1:amd64.md5sums";
  const data = await archive([{ name, content: "package data" }]);
  assert.equal(readArchive(data, new Set()).has(name), true);
  assert.throws(() => readArchive(data));
  for (const other of [
    "app/lib:amd64.list",
    "var/lib/dpkg/info/..:amd64.list",
    "var/lib/dpkg/info/a:amd64.list:stream",
  ]) {
    const invalid = await archive([{ name: other }]);
    assert.throws(() => readArchive(invalid, new Set()));
  }
});

test("sealed job metadata rejects paths outside tasks, caller grants and escaped private inputs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-job-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marker = Buffer.from("secretmarker");
  const task = {
    id: "send",
    module: "tasks/send.js",
    exportName: "send",
    serialization: "json",
  };
  async function inspect(input?: string) {
    await rm(join(root, "cache"), { recursive: true, force: true });
    const image = await exportImage(
      root,
      "clean",
      undefined,
      input ? Buffer.from(input) : undefined,
    );
    return inspectOutput(
      root,
      { archiveLimit: image.bytes, unpackedLimit: image.unpacked },
      [marker],
      true,
    );
  }
  await assert.rejects(inspect());
  for (const change of [
    { module: "tasks/../other/send.js" },
    { module: "tasks/node_modules/pkg/task.js" },
    { consumerIds: ["unauthorized"] },
    { resources: { cpuMillicores: 10000 } },
    { retry: { maxAdditionalAttempts: 1 } },
    { retry: { safe: false, maxAdditionalAttempts: 1 } },
    { retry: { safe: true, maxAdditionalAttempts: 11 } },
    { retry: { safe: true, maxAdditionalAttempts: 1, delay: 0 } },
    { onCancel: { retry: { maxAdditionalAttempts: 1 } } },
    { onFailure: { retry: { safe: true, maxAdditionalAttempts: 3 } } },
    { onCancel: { onFailure: {} } },
    { serialization: "binary" },
  ]) {
    await assert.rejects(
      inspect(JSON.stringify({ tasks: [{ ...task, ...change }] })),
    );
  }
  const report = JSON.stringify({ tasks: [task] });
  await assert.rejects(
    inspect(report.replace("send", "secret\\u006darker")),
    /Secret detected/,
  );
  assert.deepEqual((await inspect(report)).discovery, { tasks: [task] });
});

test("a cancelled scan never opens a sealed release", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-cancelled-scan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const accepted = await scanRelease(
    "image",
    root,
    AbortSignal.abort(),
    async () => {
      await writeFile(join(root, "opened"), "");
      return "";
    },
  );
  assert.equal(accepted, false);
  assert.deepEqual(await readdir(root), []);
});

test("source extraction selects one directory and rejects ambiguous or escaping entries before writing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = { name: "repo/app/index.js", content: "export default 1" };
  const extract = async (extra: Parameters<typeof archive>[0]) =>
    extractSource(gzipSync(await archive([file, ...extra])), "./app/", root);
  for (const item of [
    { name: "repo/app/../file" },
    { name: "/repo/app/file" },
    { name: "repo/app/C:\\data" },
    { name: "repo/app/sub", type: "symlink", linkname: "../../foreign" },
    { name: "repo/app/sub", type: "link", linkname: "repo/private" },
    { name: "repo/app/device", type: "fifo" },
    { name: "other/index" },
    file,
  ]) {
    await assert.rejects(extract([item]));
    assert.deepEqual(await readdir(root), []);
  }
  await extract([{ name: "repo/other/file", content: "sibling" }]);
  assert.deepEqual(await readdir(root), ["index.js"]);
  assert.equal(await readFile(join(root, "index.js"), "utf8"), file.content);
});

test("a POSIX checksum and long PAX name extract into an empty directory only", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-tar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "a".repeat(120);
  const data = await archive([{ name: "repo/app/" + name, content: "hello" }]);
  // Go tar writers use NUL followed by space after the checksum.
  data[154] = 0;
  data[155] = 32;
  await extractSource(gzipSync(data), "app", root);
  assert.equal(await readFile(join(root, name), "utf8"), "hello");
  const other = await archive([{ name: "repo/app/other", content: "another" }]);
  await assert.rejects(extractSource(gzipSync(other), "app", root));
  assert.deepEqual(await readdir(root), [name]);
});

test("repeated layer references reuse a single OCI blob and count every unpacked layer", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-duplicate-layer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { bytes, unpacked } = await exportImage(root, "old");
  const inspect = (unpackedLimit: number) =>
    inspectOutput(root, { archiveLimit: bytes, unpackedLimit }, [
      Buffer.from("secretmarker"),
    ]);
  assert.equal((await inspect(unpacked)).blobs.size, 2);
  await assert.rejects(inspect(unpacked - 1));
});

test("sealed build inspection measures the manifest and unpacked layers, refusing canaries even in overwritten files and compressed cache blobs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-sealed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marker = Buffer.from(randomBytes(32).toString("hex"));
  const limits = await exportImage(root, "clean");
  const inspect = () =>
    inspectOutput(
      root,
      { archiveLimit: limits.bytes, unpackedLimit: limits.unpacked },
      [marker],
    );
  const result = await inspect();
  assert.deepEqual(
    { image: result.image, bytes: result.bytes, unpacked: result.unpacked },
    limits,
  );
  for (const target of ["layer", "config", "cache"] as const) {
    await rm(join(root, "cache"), { recursive: true });
    Object.assign(
      limits,
      await exportImage(root, "clean", { target, value: marker }),
    );
    await assert.rejects(inspect(), /Secret detected/);
  }
  const multiline = Buffer.from("first line\nsecond line");
  await rm(join(root, "cache"), { recursive: true });
  const escaped = await exportImage(root, "clean", {
    target: "config",
    value: multiline,
  });
  await assert.rejects(
    inspectOutput(
      root,
      { archiveLimit: escaped.bytes, unpackedLimit: escaped.unpacked },
      [multiline],
    ),
    /Secret detected/,
  );
});

test("a link in place of the sealed output directory cannot redirect inspection", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-output-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = await mkdtemp(join(root, "original-"));
  const { bytes, unpacked } = await exportImage(original, "clean");
  const output = join(root, "output");
  await symlink(original, output, "junction");
  await assert.rejects(
    inspectOutput(output, { archiveLimit: bytes, unpackedLimit: unpacked }, [
      randomBytes(32),
    ]),
    /Invalid build output/,
  );
});

test("a later layer cannot write through an earlier link and forged bytes or excess expansion never reach publication", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-oci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const value = randomBytes(32);
  const { bytes, unpacked } = await exportImage(root, "clean");
  const inspect = (archiveLimit: number, unpackedLimit: number) =>
    inspectOutput(root, { archiveLimit, unpackedLimit }, [value]);
  await assert.rejects(inspect(bytes - 1, unpacked));
  await assert.rejects(inspect(bytes, unpacked - 1));
  const path = join(root, "export.oci");
  const changed = await readFile(path);
  changed[512] = 1;
  await writeFile(path, changed);
  await assert.rejects(inspect(bytes, unpacked));
  const linked = await exportImage(root, "changed", { target: "link", value });
  await assert.rejects(inspect(linked.bytes, linked.unpacked));
});

test("management publishes only the measured digest and rejects a changed read-back or redirected upload", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nmt-publication-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const limits = await exportImage(root, "approved");
  const image = await inspectOutput(
    root,
    { archiveLimit: limits.bytes, unpackedLimit: limits.unpacked },
    [randomBytes(32)],
  );
  const layout = await scannerLayout(root, image);
  const index = JSON.parse(await readFile(join(layout, "index.json"), "utf8"));
  assert.equal(index.manifests[0].digest, image.image);
  assert.deepEqual(
    await readFile(join(layout, "blobs", "sha256", image.image.slice(7))),
    image.manifest,
  );
  await assert.rejects(scannerLayout(root, image));
  const store = localRegistry();
  let authorized = false;
  const publish = () =>
    publishManifest(store.request, "1".repeat(64), image, async () => {
      assert.equal(store.blobs.size, 3);
      if (!authorized) throw new Error("Access revoked");
    });
  await assert.rejects(publish(), /Access revoked/);
  assert.equal(store.manifests.size, 0);
  authorized = true;
  await publish();
  assert.equal(store.blobs.size, 3);
  assert.deepEqual(store.manifests.get(limits.image), image.manifest);
  store.wrongContent = true;
  await assert.rejects(publish());
  store.wrongContent = false;
  store.blobs.clear();
  store.foreignUpload = true;
  await assert.rejects(publish());
  assert.equal(store.blobs.size, 0);
});

test("the source client asks for read access to just the selected repo and never forwards its authority on a redirect", async () => {
  const commit = "b".repeat(40);
  const source = {
    repoId: 4567,
    repository: "studio/storefront",
    commit,
    installationId: 456,
  };
  let redirected = false;
  let foreign = false;
  const bytes = gzipSync(
    await archive([{ name: "repo/file", content: "hello" }]),
  );
  const fetcher: typeof fetch = async (url, init) => {
    const target = new URL(String(url));
    const authorized = !!new Headers(init?.headers).get("authorization");
    if (
      target.origin === "https://api.github.com" &&
      target.pathname === "/app/installations/456/access_tokens"
    ) {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        repository_ids: [4567],
        permissions: { contents: "read" },
      });
      assert.ok(authorized);
      return Response.json(
        {
          token: randomBytes(20).toString("hex"),
          permissions: { contents: "read" },
          repositories: [
            { id: foreign ? 9876 : 4567, full_name: "studio/storefront" },
          ],
        },
        { status: 201 },
      );
    }
    if (
      target.origin === "https://api.github.com" &&
      target.pathname === "/repos/studio/storefront/tarball/" + commit &&
      authorized
    ) {
      return Response.redirect(
        redirected
          ? "https://foreign.invalid/"
          : "https://codeload.github.com/studio/storefront/legacy.tar.gz/" +
              commit,
      );
    }
    assert.equal(target.hostname, "codeload.github.com");
    assert.ok(!authorized);
    return new Response(new Uint8Array(bytes));
  };
  const fetchSource = () =>
    fetchCommit(source, "synthetic", fetcher, AbortSignal.timeout(3000));
  assert.deepEqual(await fetchSource(), bytes);
  foreign = true;
  await assert.rejects(fetchSource(), /Source unavailable/);
  foreign = false;
  redirected = true;
  await assert.rejects(fetchSource(), /Source unavailable/);
});

test("both scanner boundaries fail closed on findings, missing inventory or unavailable data", async () => {
  const signal = AbortSignal.timeout(2000);
  for (const kind of ["dependencies", "image"] as const) {
    const scan = (result: object) =>
      scanRelease(kind, "/sealed", signal, async (args) => {
        // A fresh scanner must not share cached analysis of private artifacts.
        const backend = args.indexOf("--cache-backend");
        if (backend < 0 || args[backend + 1] !== "memory")
          throw new Error("Shared cache");
        return JSON.stringify(result);
      });
    const clean = {
      SchemaVersion: 2,
      Results: [
        {
          Target: "package-lock.json",
          Packages: [{ Name: "one", Version: "1.0.0" }],
        },
      ],
    };
    assert.ok(await scan(clean));
    assert.equal(
      await scan({
        ...clean,
        Results: [
          { ...clean.Results[0], Vulnerabilities: [{ Severity: "HIGH" }] },
        ],
      }),
      false,
    );
    assert.equal(await scan({ SchemaVersion: 2, Results: [] }), false);
    assert.equal(
      await scanRelease(kind, "/sealed", signal, async () => {
        throw new Error();
      }),
      false,
    );
  }
});
