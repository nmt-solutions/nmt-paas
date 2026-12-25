import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupBucket } from "../test/console/backup-store";
import { privateBackupStore } from "../src/services/backup-objects";
import { backupPolicy } from "../src/services/postgres-backup-policy";

test("the owner shares backup bytes and manual slots across databases without shortening protected retention", () => {
  for (const [plan, gb, slots, hours, days] of [
    ["Free", 8, 1, 24, 3],
    ["Starter", 64, 100, 6, 8],
    ["Pro", 512, 100, 1, 31],
  ] as const) {
    const day = 86_400_000;
    const now = days * day;
    const bytes = gb * 1_000_000_000;
    const policy = backupPolicy(plan, now, {
      bytes: bytes - 10,
      snapshots: slots,
    });
    assert.equal(policy.canStore(10), true);
    assert.equal(policy.canStore(11), false);
    assert.equal(policy.canSnapshot, false);
    assert.equal(
      backupPolicy(plan, now, { bytes: 0, snapshots: slots - 1 }).canSnapshot,
      true,
    );
    assert.equal(policy.due(now - hours * 3_600_000 + 1), false);
    assert.equal(policy.due(now - hours * 3_600_000), true);
    assert.equal(policy.expiresAt, now + days * day);
    const expired = { expiresAt: now, pinned: false };
    assert.equal(policy.canExpire(expired, false), false);
    assert.equal(policy.canExpire({ ...expired, pinned: true }, true), false);
    assert.equal(
      policy.canExpire({ ...expired, expiresAt: now + 1 }, true),
      false,
    );
    assert.equal(policy.canExpire(expired, true), true);
  }
});

test("a full account can recheck a newer backup before expiring an older one", () => {
  const policy = backupPolicy("Free", 100, {
    bytes: 8_000_000_000,
    snapshots: 1,
  });
  const oldest = {
    id: "old",
    state: "verified" as const,
    createdAt: 1,
    expiresAt: 100,
    pinned: false,
  };
  const newer = { ...oldest, id: "new", createdAt: 50, expiresAt: 150 };
  assert.equal(policy.canStore(1), false);
  assert.equal(policy.recheckForExpiry([newer, oldest]), "new");
  assert.equal(
    policy.recheckForExpiry([{ ...newer, expiresAt: 100 }, oldest]),
    "new",
  );
  // A nonce and tag alone use 28 bytes. Without room for a payload,
  // recheck an existing copy instead of trying to write a new one.
  const nearlyFull = backupPolicy("Free", 100, {
    bytes: policy.limit - 28,
    snapshots: 0,
  });
  assert.equal(nearlyFull.canSnapshot, false);
  assert.equal(
    nearlyFull.recheckForExpiry([{ ...newer, expiresAt: 100 }, oldest]),
    "new",
  );
  assert.equal(
    backupPolicy("Free", 100, { bytes: policy.limit - 29, snapshots: 0 })
      .canSnapshot,
    true,
  );
  assert.equal(policy.recheckForExpiry([oldest]), undefined);
  assert.equal(
    policy.recheckForExpiry([newer, { ...oldest, pinned: true }]),
    undefined,
  );
  assert.equal(
    policy.recheckForExpiry([{ ...newer, state: "unavailable" }, oldest]),
    undefined,
  );
  assert.equal(
    policy.recheckForExpiry([newer, { ...oldest, expiresAt: 101 }]),
    undefined,
  );
});

test("a multi-object archive requires private signatures, the exact owner, every byte and separate recovery custody", async (t) => {
  const bucket = await backupBucket();
  t.after(bucket.close);
  const dir = await mkdtemp(join(tmpdir(), "nmt-objects-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keys = { v1: randomBytes(32).toString("hex") };
  const store = privateBackupStore(bucket.settings, keys);
  const scope = {
    ownerId: "member",
    projectId: 7,
    environmentId: randomUUID(),
    serviceId: randomUUID(),
    volumeId: randomUUID(),
    executionId: randomUUID(),
    requestId: randomUUID(),
    id: randomUUID(),
    kind: "manual" as const,
  };
  const source = join(dir, "source");
  const marker = Buffer.from("synthetic customer row");
  const body = Buffer.alloc(9_000_000, marker);
  await writeFile(source, body);
  const manifest = await store.publish(scope, source, "v1", async () => {});
  const entries = [...bucket.objects.entries()];
  assert.ok(entries.length > 1);
  assert.equal(
    entries.reduce((n, [, value]) => n + value.length, 0),
    manifest.bytes,
  );
  assert.ok(entries.every(([, value]) => !value.includes(marker)));
  const [path, chunk] = entries[0]!;
  assert.equal((await fetch(bucket.settings.endpoint + path)).status, 403);
  const receive = (adapter = store, identity = scope) =>
    adapter.read(identity, manifest, join(dir, randomUUID()));
  await assert.rejects(
    receive(
      privateBackupStore(bucket.settings, {
        v1: randomBytes(32).toString("hex"),
      }),
    ),
  );
  await assert.rejects(receive(store, { ...scope, ownerId: "other" }));
  bucket.objects.delete(path);
  await assert.rejects(receive());
  bucket.objects.set(path, chunk.subarray(1));
  await assert.rejects(receive());
  bucket.objects.set(path, Buffer.alloc(chunk.length));
  await assert.rejects(receive());
  bucket.objects.set(path, chunk);
  const output = join(dir, "received");
  await store.read(scope, manifest, output);
  assert.ok(body.equals(await readFile(output)));
  await store.remove({ ...scope, serviceId: randomUUID() }, manifest);
  assert.equal(bucket.objects.size, entries.length);
  // A success response without removal must not release encrypted bytes.
  bucket.failure.delete = 204;
  await assert.rejects(store.remove(scope, manifest));
  bucket.failure.delete = 0;
  await store.remove(scope, manifest);
  assert.equal(bucket.objects.size, 0);
});

test("a lost PUT reply is distinguishable from a rejected reservation and cannot release storage", async (t) => {
  const bucket = await backupBucket();
  t.after(bucket.close);
  const dir = await mkdtemp(join(tmpdir(), "nmt-reply-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "archive");
  await writeFile(source, randomBytes(64));
  const store = privateBackupStore(bucket.settings, {
    v1: randomBytes(32).toString("hex"),
  });
  const scope = {
    id: randomUUID(),
    ownerId: "owner",
    projectId: 1,
    environmentId: randomUUID(),
    serviceId: randomUUID(),
    volumeId: randomUUID(),
    requestId: randomUUID(),
    executionId: randomUUID(),
    kind: "scheduled" as const,
  };
  await assert.rejects(
    store.publish(scope, source, "v1", async () => {
      throw new Error("capacity");
    }),
    /capacity/,
  );
  assert.equal(bucket.objects.size, 0);
  bucket.failure.losePutReply = true;
  await assert.rejects(
    store.publish(scope, source, "v1", async () => {}),
    /Upload outcome unknown/,
  );
  assert.equal(bucket.objects.size, 1);
});

test("WAL stays bound to its stream, range and original recovery key across rotation", async (t) => {
  const bucket = await backupBucket();
  t.after(bucket.close);
  const dir = await mkdtemp(join(tmpdir(), "nmt-wal-keys-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keys = {
    v1: randomBytes(32).toString("hex"),
    v2: randomBytes(32).toString("hex"),
  };
  const store = privateBackupStore(bucket.settings, keys);
  const scope = {
    id: randomUUID(),
    ownerId: "member",
    projectId: 7,
    serviceId: randomUUID(),
    environmentId: randomUUID(),
    volumeId: randomUUID(),
    requestId: randomUUID(),
    executionId: randomUUID(),
    kind: "wal" as const,
    batch: {
      first: 100,
      next: 102,
      systemId: "456",
      timeline: 1,
      through: 500,
      closedAt: 510,
      changes: 800,
    },
  };
  const file = join(dir, "wal");
  const payload = randomBytes(800);
  await writeFile(file, payload);
  const manifest = await store.publish(scope, file, "v1", async () => {});
  const rotated = privateBackupStore(bucket.settings, { v2: keys.v2 });
  assert.throws(() => rotated.requireKey(scope, manifest));
  assert.throws(() =>
    privateBackupStore(bucket.settings, { v1: keys.v2 }).requireKey(
      scope,
      manifest,
    ),
  );
  const received = join(dir, "received");
  for (const change of [
    { timeline: 2 },
    { systemId: "123" },
    { next: 103 },
    { through: 501 },
    { changes: 1 },
  ]) {
    await assert.rejects(
      store.read(
        { ...scope, batch: { ...scope.batch, ...change } },
        manifest,
        received,
      ),
    );
  }
  await assert.rejects(
    store.read({ ...scope, volumeId: randomUUID() }, manifest, received),
  );
  await assert.rejects(rotated.read(scope, manifest, received));
  await store.read(scope, manifest, received);
  assert.ok(payload.equals(await readFile(received)));
});
