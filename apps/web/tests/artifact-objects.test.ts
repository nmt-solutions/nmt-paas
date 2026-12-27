import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { artifactBucket } from "../test/console/artifact-store";
import settings from "../src/config/artifacts.json";
import { privateArtifacts } from "../src/services/artifact-objects";

test("the private store verifies a bounded signed object and rejects changed bytes", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const manifest = {
    id: randomUUID(),
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  await store.publish(manifest, Buffer.from("abc"));
  assert.deepEqual(await store.read(manifest), Buffer.from("abc"));
  assert.equal(bucket.objects.size, 1);
  for (const value of bucket.objects.values()) value.fill(0);
  await assert.rejects(store.read(manifest));
  await store.remove(manifest);
  assert.equal(bucket.objects.size, 0);
});

test("multipart rejects an invalid completion and aborts every staged part", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  bucket.failure.completion = true;
  await assert.rejects(store.publish(manifest, data), { reason: "rejected" });
  assert.equal(bucket.uploads.size, 0);
  assert.equal(bucket.objects.size, 0);
});

test("a lost completion reply only succeeds after full verified readback", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  bucket.failure.loseReply = true;
  await store.publish(manifest, data);
  assert.equal(bucket.uploads.size, 0);
  assert.equal(bucket.objects.size, 1);
  assert.ok(data.equals(await store.read(manifest)));
});

test("failed abort stays uncertain until cleanup removes the exact staged upload", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  bucket.failure.part = true;
  bucket.failure.abort = true;
  await assert.rejects(store.publish(manifest, data), { reason: "uncertain" });
  assert.equal(bucket.uploads.size, 1);
  bucket.failure.abort = false;
  await store.remove(manifest);
  assert.equal(bucket.uploads.size, 0);
});

test("neither PUT nor completion can replace another manifest at the same key", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  const first = {
    ...manifest,
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  await store.publish(first, Buffer.from("abc"));
  await assert.rejects(store.publish(first, Buffer.from("abc")));
  await assert.rejects(store.publish(manifest, data));
  assert.equal(bucket.uploads.size, 0);
  assert.deepEqual(await store.read(first), Buffer.from("abc"));
});

test("an abort acknowledgment after a dropped completion does not prove object absence", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  bucket.failure.loseReply = true;
  bucket.failure.absentAbort = true;
  await store.publish(manifest, data);
  assert.equal(bucket.objects.size, 1);
  assert.ok((await store.read(manifest)).equals(data));
});

test("archive custody rejects the artifact bucket or an object credential reused for recovery", async () => {
  await using bucket = await artifactBucket();
  const { privateBackupStore } = await import("../src/services/backup-objects");

  const original = settings.bucket;
  settings.bucket = bucket.settings.bucket;
  try {
    assert.throws(() => privateBackupStore(bucket.settings, {}));
    assert.throws(() =>
      privateBackupStore(
        { ...bucket.settings, bucket: "isolated-backups" },
        { v1: bucket.settings.secretAccessKey },
      ),
    );
  } finally {
    settings.bucket = original;
  }
});

test("a 200 completion carrying InvalidPart aborts without publishing any bytes", async () => {
  await using bucket = await artifactBucket();
  const store = privateArtifacts(bucket.settings);
  const data = Buffer.alloc(5242881, 1);
  const manifest = {
    id: randomUUID(),
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  bucket.failure.embedded = true;
  await assert.rejects(store.publish(manifest, data), { reason: "rejected" });
  assert.equal(bucket.objects.size, 0);
  assert.equal(bucket.uploads.size, 0);
});
