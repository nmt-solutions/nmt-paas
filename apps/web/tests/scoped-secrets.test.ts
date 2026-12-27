import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Client } from "pg";

const connectionString = process.env.AUTH_TEST_DATABASE_URL;
assert.ok(connectionString, "Use the disposable auth workflow runner");
const url = new URL(connectionString);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
assert.match(
  url.searchParams.get("options") ?? "",
  /^-c search_path=auth_test_[a-f0-9]{32}$/,
  "Use the auth workflow runner's isolated schema",
);
const db = new Client({ connectionString });
await db.connect();

const custodyDatabase = "custody_" + randomUUID().replaceAll("-", "");
await db.query(`CREATE DATABASE "${custodyDatabase}"`);
after(async () => {
  try {
    await independent.end();
    await db.query(`DROP DATABASE "${custodyDatabase}"`);
  } finally {
    await db.end();
  }
});
const custodyUrl = new URL("/" + custodyDatabase, url);
const independent = new Client({ connectionString: custodyUrl.href });
await independent.connect();
await independent.query(
  await readFile(
    new URL(
      "../../../packages/database/database/secret-custody.sql",
      import.meta.url,
    ),
    "utf8",
  ),
);

Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  DEV_DATABASE_URL: connectionString,
  PROD_DATABASE_URL: "postgres://fixture@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
  ENV_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  SERVICE_SECRET_KEY: randomBytes(32).toString("hex"),
  SECRET_AUTHORITY_DATABASE_URL: custodyUrl.href,
});
const { SecretCustody } = await import("../src/services/secret-custody");
const {
  listSecrets: list,
  manageSecret: manage,
  SecretRoot,
  SecretChecks,
} = await import("../src/services/scoped-secrets");
const manageSecret = (...args: Parameters<typeof manage>) =>
  manage(...args).pipe(Effect.provide(SecretCustody.layer));
const listSecrets = (...args: Parameters<typeof list>) =>
  list(...args).pipe(Effect.provide(SecretCustody.layer));
const { getEnvVars } = await import("@repo/database/access-layer/env-vars.dal");

async function setup(kind: "frontend" | "backend" = "backend") {
  const ownerId = randomUUID();
  const {
    rows: [project],
  } = await db.query(
    `
    INSERT INTO "Projects" (name, "userId", "createdBy") VALUES ('Shop', $1, $1)
    RETURNING id, "productionEnvironmentId"
  `,
    [ownerId],
  );
  const {
    rows: [service, sibling],
  } = await db.query(
    `
    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
    VALUES ($1, $3, 'Orders', $2), ($1, 'job', 'Invoices', $2) RETURNING id
  `,
    [project.id, ownerId, kind],
  );
  const target = {
    projectId: Number(project.id),
    serviceId: String(service.id),
  };
  const environmentId = String(project.productionEnvironmentId);
  const consumer = {
    ...target,
    ownerId,
    environmentId,
  };
  const value = Redacted.make(randomUUID());
  await Effect.runPromise(
    manageSecret(target, ownerId, {
      action: "create",
      environmentId,
      name: "TOKEN",
      value,
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  const inventory = () => Effect.runPromise(listSecrets(target, ownerId));
  const { items } = await inventory();
  const [secret] = items;
  assert.ok(secret);
  return {
    target,
    consumer,
    siblingId: String(sibling.id),
    value,
    secret,
    inventory,
  };
}

// Observe recovery inside the real operation. No plaintext leaves the receiver.
async function verify(
  identity: Awaited<ReturnType<typeof setup>>["consumer"],
  reference: { id: string; version: number },
  expected?: Redacted.Redacted<string>,
) {
  let matches = false;
  await Effect.runPromise(
    manageSecret(identity, identity.ownerId, {
      action: "verify",
      id: reference.id,
      version: reference.version,
      environmentId: identity.environmentId,
    }).pipe(
      Effect.provideService(SecretChecks, {
        ...SecretChecks.verifier,
        async unbound(operation, take) {
          const value = await take(operation.operationId);
          if (!value || !expected) return;
          matches =
            Redacted.value(value).toString() === Redacted.value(expected) &&
            !JSON.stringify(value).includes(Redacted.value(expected));
        },
      }),
      Effect.provide(SecretRoot.layer),
    ),
  );
  return matches;
}

test("the build canary name cannot be assigned to a build, including by changing runtime access", async () => {
  const { target, consumer, value, inventory } = await setup();
  const { ownerId, environmentId } = consumer;
  const change = (command: Parameters<typeof manage>[2]) =>
    Effect.runPromise(
      manageSecret(target, ownerId, command).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const create = {
    action: "create",
    environmentId,
    name: "NMT_CANARY",
    value,
  } as const;
  await assert.rejects(change({ ...create, consumer: "build" }));
  await change({ ...create, consumer: "runtime" });
  const find = async () =>
    (await inventory()).items.find((item) => item.name === create.name);
  const runtime = await find();
  assert.ok(runtime);
  await assert.rejects(
    change({
      action: "bind",
      environmentId,
      id: runtime.id,
      version: runtime.version,
      consumer: "build",
    }),
  );
  assert.deepEqual(await find(), runtime);
});

test("service retirement persists a custody failure and revokes only its own backup across a stale restore", async () => {
  const { retireService } = await import("../src/services/service-retirement");
  const { consumer, target, siblingId, secret, inventory } = await setup();
  const { ownerId, environmentId } = consumer;
  const sibling = { ...target, serviceId: siblingId };
  await Effect.runPromise(
    manageSecret(sibling, ownerId, {
      action: "create",
      environmentId,
      name: "TOKEN",
      value: Redacted.make(randomUUID()),
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  const retire = () =>
    Effect.runPromise(retireService(ownerId, { ...target, environmentId }));
  // A changed independent version cannot be revoked from this stale inventory.
  await independent.query(
    'UPDATE "SecretAuthority" SET version=2 WHERE id=$1',
    [secret.id],
  );
  assert.equal((await retire()).pending, 1);
  await assert.rejects(inventory(), { status: 404 });
  const { deactivateProject } =
    await import("@repo/database/access-layer/project-retirement.dal");
  await assert.rejects(
    Effect.runPromise(deactivateProject(target.projectId, ownerId)),
    /Service cleanup pending/,
  );
  await independent.query(
    'UPDATE "SecretAuthority" SET version=1 WHERE id=$1',
    [secret.id],
  );
  assert.equal((await retire()).pending, 0);
  assert.equal((await retire()).pending, 0);
  await db.query('UPDATE "ProjectServices" SET retirement=null WHERE id=$1', [
    target.serviceId,
  ]);
  assert.equal((await inventory()).items[0]?.recovery, "revoked");
  await assert.rejects(verify(consumer, secret));
  const unaffected = await Effect.runPromise(listSecrets(sibling, ownerId));
  assert.equal(unaffected.items[0]?.revokedAt, null);
  assert.equal(unaffected.items[0]?.recovery, "saved");
});

test("an empty restored inventory cannot confirm retirement while custody still has a live copy", async () => {
  const { retireService } = await import("../src/services/service-retirement");
  const { consumer, target, secret, inventory } = await setup();
  const { ownerId, environmentId } = consumer;
  const retire = () =>
    Effect.runPromise(retireService(ownerId, { ...target, environmentId }));

  // Restore the application to before this secret was created. Its independent
  // backup is outside that restore and has no matching approved version.
  await db.query('DELETE FROM "ServiceSecrets" WHERE id = $1', [secret.id]);
  assert.equal((await retire()).pending, 1);
  await assert.rejects(inventory(), { status: 404 });
  assert.equal((await retire()).pending, 1);
  const active = await independent.query(
    'SELECT id FROM "SecretAuthority" WHERE id = $1 AND "revokedAt" IS NULL',
    [secret.id],
  );
  assert.equal(active.rowCount, 1);

  // After independent reconciliation the same retry can safely complete.
  await independent.query(
    'UPDATE "SecretAuthority" SET "revokedAt" = now(), ciphertext = NULL WHERE id = $1',
    [secret.id],
  );
  assert.equal((await retire()).pending, 0);
});

test("an older application backup cannot reinstate a revoked version or its authority to rotate", async () => {
  const { consumer, target, secret, value, inventory } = await setup();
  const { ownerId, environmentId } = consumer;
  const change = (action: "revoke" | "rotate") =>
    Effect.runPromise(
      manageSecret(target, ownerId, {
        action,
        environmentId,
        id: secret.id,
        version: 1,
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  await db.query(
    `CREATE TEMP TABLE before_revoke AS SELECT * FROM "ServiceSecrets" WHERE id = $1`,
    [secret.id],
  );
  await change("revoke");
  await assert.rejects(verify(consumer, secret, value));
  // Restore the affected rows, including the application audit, to their
  // pre-revocation contents. The independent authority must still deny use.
  await db.query(
    `DELETE FROM "SecretAccessEvents" WHERE "secretId" = $1 AND action = 'revoke'`,
    [secret.id],
  );
  await db.query(
    `UPDATE "ServiceSecrets" s SET "revokedAt" = b."revokedAt" FROM before_revoke b WHERE s.id = b.id`,
  );
  await assert.rejects(verify(consumer, secret, value));
  await assert.rejects(change("rotate"));
  await assert.rejects(
    Effect.runPromise(
      manageSecret(target, ownerId, {
        action: "recover",
        id: secret.id,
        environmentId,
        version: 1,
        backupVersion: 1,
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    ),
  );
  assert.ok((await inventory()).items[0]?.revokedAt);
});

test("an interrupted rotation fences the old check and only the independently held key can recover the latest backup", async () => {
  const { consumer, target, secret, value, inventory } = await setup();
  const { ownerId, environmentId } = consumer;
  const run = (command: Parameters<typeof manageSecret>[2]) =>
    Effect.runPromise(
      manageSecret(target, ownerId, command).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const reference = { environmentId, id: secret.id, version: 1 };
  const rotate = () => run({ ...reference, action: "rotate" });
  const siblingValue = Redacted.make(randomUUID());
  await run({
    action: "create",
    environmentId,
    name: "OTHER",
    value: siblingValue,
  });
  const other = (await inventory()).items.find((item) => item.name === "OTHER");
  assert.ok(other);
  // Fail the application COMMIT after the independent write succeeded.
  await db.query(`
    CREATE FUNCTION fail_rotation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'interrupted rotation'; END $$;
    CREATE CONSTRAINT TRIGGER interrupt_rotation AFTER INSERT ON "SecretAccessEvents"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action = 'rotate')
      EXECUTE FUNCTION fail_rotation()
  `);
  try {
    await assert.rejects(rotate());
  } finally {
    await db.query(`DROP TRIGGER interrupt_rotation ON "SecretAccessEvents"`);
  }
  await assert.rejects(rotate());
  await assert.rejects(verify(consumer, secret, value));
  assert.equal(await verify(consumer, other, siblingValue), true);
  const latest = () =>
    inventory().then(({ items }) =>
      items.find((item) => item.id === secret.id),
    );
  assert.equal((await latest())?.recovery, "required");
  const restore = (backupVersion: number) =>
    run({ ...reference, action: "recover", backupVersion });
  await assert.rejects(restore(1));
  const offline = process.env.SERVICE_SECRET_KEY!;
  try {
    process.env.SERVICE_SECRET_KEY = randomBytes(32).toString("hex");
    await assert.rejects(restore(2));
    assert.equal((await latest())?.version, 1);
  } finally {
    process.env.SERVICE_SECRET_KEY = offline;
  }
  await restore(2);
  const current = await latest();
  assert.ok(current);
  assert.equal(current.keyVersion, 2);
  assert.equal(current.recovery, "recovered");
  assert.equal(await verify(consumer, current, value), true);
  await db.query(
    `DELETE FROM "ServiceSecretVersions" WHERE "secretId" = $1 AND version = 2`,
    [secret.id],
  );
  assert.equal((await latest())?.recovery, "required");
  await run({ ...reference, action: "recover", version: 2, backupVersion: 2 });
  assert.equal(await verify(consumer, current, value), true);
  assert.equal(await verify(consumer, other, siblingValue), true);
});

test("revocation can retire a damaged copy without a decryption key or restoring access first", async () => {
  const { consumer, target, secret, inventory } = await setup();
  const reference = {
    environmentId: consumer.environmentId,
    id: secret.id,
    version: 1,
  };
  await db.query(
    `UPDATE "ServiceSecretVersions" SET ciphertext = 'damaged' WHERE "secretId" = $1`,
    [secret.id],
  );
  await Effect.runPromise(
    manageSecret(target, consumer.ownerId, {
      ...reference,
      action: "revoke",
    }).pipe(
      Effect.provideService(SecretRoot, {
        legacy: Redacted.make(""),
        service: Redacted.make(""),
      }),
      Effect.provide(SecretChecks.layer),
    ),
  );
  const current = (await inventory()).items[0];
  assert.equal(current?.recovery, "revoked");
  assert.equal(current?.backup, null);
});

test("a restored owner can revoke the current backup without first decrypting or restoring it", async () => {
  const { consumer, target, secret, inventory } = await setup();
  const reference = {
    environmentId: consumer.environmentId,
    id: secret.id,
    version: secret.version,
  };
  await Effect.runPromise(
    manageSecret(target, consumer.ownerId, {
      ...reference,
      action: "rotate",
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  await db.query('UPDATE "ServiceSecrets" SET version = 1 WHERE id = $1', [
    secret.id,
  ]);
  await db.query(
    'DELETE FROM "ServiceSecretVersions" WHERE "secretId" = $1 AND version = 2',
    [secret.id],
  );

  const revoke = (backupVersion?: number) =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        ...reference,
        action: "revoke",
        backupVersion,
      }).pipe(
        Effect.provideService(SecretRoot, {
          legacy: Redacted.make(""),
          service: Redacted.make(""),
        }),
        Effect.provide(SecretChecks.layer),
      ),
    );
  await assert.rejects(revoke());
  await assert.rejects(revoke(3));
  const pending = (await inventory()).items[0];
  assert.equal(pending?.backup?.version, 2);
  await revoke(2);
  const revoked = (await inventory()).items[0];
  assert.equal(revoked?.version, 2);
  assert.equal(revoked?.recovery, "revoked");
  assert.equal(revoked?.backup, null);
  await assert.rejects(verify(consumer, secret));
});

test("a custody outage denies private access without disabling public configuration", async () => {
  const { target, consumer, secret, inventory, value } =
    await setup("frontend");
  const { ownerId, environmentId } = consumer;
  const connection = process.env.SECRET_AUTHORITY_DATABASE_URL;
  try {
    process.env.SECRET_AUTHORITY_DATABASE_URL =
      "postgres://fixture@127.0.0.1:1/unused";
    await assert.rejects(verify(consumer, secret, value));
    await Effect.runPromise(
      manageSecret(target, ownerId, {
        action: "createPublic",
        name: "REGION",
        environmentId,
        value: "Mumbai",
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
    const { publicValues, items } = await inventory();
    assert.equal(publicValues[0]?.value, "Mumbai");
    assert.equal(items[0]?.recovery, "unavailable");
    assert.equal(items[0]?.consumer, null);
  } finally {
    process.env.SECRET_AUTHORITY_DATABASE_URL = connection;
  }
  assert.equal(await verify(consumer, secret, value), true);
});

test("competing rotations commit one new key for the same job consumer and preserve its private bytes", async () => {
  const { target, consumer, siblingId, secret, value } = await setup();
  const { ownerId, environmentId } = consumer;
  const job = { ...target, serviceId: siblingId };
  const run = (command: Parameters<typeof manageSecret>[2]) =>
    Effect.runPromise(
      manageSecret(job, ownerId, command).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const input = Redacted.make(randomUUID());
  await run({
    action: "create",
    name: secret.name,
    value: input,
    environmentId,
    consumer: "job",
  });
  const {
    items: [item],
  } = await Effect.runPromise(listSecrets(job, ownerId));
  assert.ok(item);
  const reference = { id: item.id, version: 1, environmentId };
  const rotate = () => run({ ...reference, action: "rotate" });
  const attempts = await Promise.allSettled([rotate(), rotate()]);
  assert.equal(
    attempts.filter((attempt) => attempt.status === "fulfilled").length,
    1,
  );
  const check = { ...reference, action: "check", consumer: "job" } as const;
  await assert.rejects(run(check));
  let matches = false;
  await Effect.runPromise(
    manageSecret(job, ownerId, { ...check, version: 2 }).pipe(
      Effect.provideService(SecretRoot, {
        legacy: Redacted.make(randomBytes(32).toString("hex")),
        service: Redacted.make(process.env.SERVICE_SECRET_KEY!),
      }),
      Effect.provideService(SecretChecks, {
        ...SecretChecks.verifier,
        async job(operation, take) {
          const material = await take(operation.operationId);
          matches = Boolean(
            material &&
            Redacted.value(material).toString() === Redacted.value(input),
          );
        },
      }),
    ),
  );
  assert.equal(matches, true);
  assert.equal(await verify(consumer, secret, value), true);
  await run({ ...reference, version: 2, action: "revoke" });
  await assert.rejects(run({ ...check, version: 2 }));
  assert.equal(await verify(consumer, secret, value), true);
  const history = await db.query(
    `
    SELECT action, consumer, version, "keyVersion" FROM "SecretAccessEvents"
    WHERE "secretId" = $1 AND action IN ('rotate','revoke') ORDER BY "createdAt"
  `,
    [item.id],
  );
  assert.deepEqual(history.rows, [
    { action: "rotate", consumer: "job", version: 2, keyVersion: 2 },
    { action: "revoke", consumer: "job", version: 2, keyVersion: 2 },
  ]);
});

test("a check waiting to take its value loses access when that version is revoked", async () => {
  const { target, consumer, secret } = await setup();
  const { ownerId, environmentId } = consumer;
  const reference = { environmentId, id: secret.id, version: 1 };
  let revoked = false;
  let delivered = false;
  const result = Effect.runPromise(
    manageSecret(target, ownerId, { ...reference, action: "verify" }).pipe(
      Effect.provideService(SecretChecks, {
        ...SecretChecks.verifier,
        async unbound(operation, take) {
          await Effect.runPromise(
            manageSecret(target, ownerId, {
              ...reference,
              action: "revoke",
            }).pipe(
              Effect.provide(SecretRoot.layer),
              Effect.provide(SecretChecks.layer),
            ),
          );
          revoked = true;
          delivered = Boolean(await take(operation.operationId));
        },
      }),
      Effect.provide(SecretRoot.layer),
    ),
  );
  await assert.rejects(result);
  assert.equal(revoked, true);
  assert.equal(delivered, false);
});

test("only the approved exposed artifact for a retired version can be removed", async (t) => {
  const { target, consumer, secret, siblingId } = await setup();
  const { ownerId, environmentId } = consumer;
  const dir = await mkdtemp(join(tmpdir(), "secret-exposure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const artifactId = randomUUID();
  const unrelated = join(dir, randomUUID());
  const artifact = join(dir, artifactId);
  const bytes = randomBytes(256);
  const digest = createHash("sha256").update(bytes).digest("hex");
  await writeFile(artifact, bytes);
  await writeFile(unrelated, bytes);
  await independent.query(
    `
    INSERT INTO "ApprovedSecretExposures" (id, "secretId", version, digest, directory)
    VALUES ($1, $2, 1, $3, $4)`,
    [artifactId, secret.id, digest, dir],
  );
  const { removeExposedArtifact } =
    await import("../src/services/scoped-secrets");
  const request = { environmentId, id: secret.id, version: 1, artifactId };
  const remove = (
    input = request,
    serviceId = target.serviceId,
    user = ownerId,
  ) =>
    Effect.runPromise(
      removeExposedArtifact({ ...target, serviceId }, user, input, dir).pipe(
        Effect.provide(SecretCustody.layer),
      ),
    );
  await assert.rejects(remove());
  await Effect.runPromise(
    manageSecret(target, ownerId, {
      action: "rotate",
      environmentId,
      id: secret.id,
      version: 1,
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  await assert.rejects(remove(request, siblingId));
  await assert.rejects(remove(request, target.serviceId, randomUUID()));
  await assert.rejects(remove({ ...request, environmentId: randomUUID() }));
  await assert.rejects(remove({ ...request, version: 2 }));
  await assert.rejects(remove({ ...request, artifactId: randomUUID() }));
  await access(artifact);
  await writeFile(artifact, randomBytes(256));
  await assert.rejects(remove());
  await access(artifact);
  await writeFile(artifact, bytes);
  await remove();
  await assert.rejects(access(artifact), { code: "ENOENT" });
  assert.ok((await readFile(unrelated)).equals(bytes));
  await writeFile(artifact, bytes);
  await remove();
  await access(artifact);
});

test("a build check delivers just its bound version once, after audit, then clears the bytes", async () => {
  const { target, consumer, value, secret } = await setup();
  const reference = {
    environmentId: consumer.environmentId,
    id: secret.id,
    version: 1,
  };
  await Effect.runPromise(
    manageSecret(target, consumer.ownerId, {
      ...reference,
      action: "bind",
      consumer: "build",
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  let bytes: Buffer | undefined;
  let authorized = false;
  let wrongOperationDenied = false;
  let spent = false;
  let audited = false;
  const result = await Effect.runPromise(
    manageSecret(target, consumer.ownerId, {
      ...reference,
      version: 2,
      action: "check",
      consumer: "build",
    }).pipe(
      Effect.provideService(SecretChecks, {
        ...SecretChecks.verifier,
        async build(operation, take) {
          const event = await db.query(
            `SELECT 1 FROM "SecretAccessEvents" WHERE id = $1 AND "secretId" = $2 AND version = 2
              AND action = 'verify' AND consumer = 'build' AND "actorId" = $3`,
            [operation.operationId, secret.id, consumer.ownerId],
          );
          audited = event.rowCount === 1;
          wrongOperationDenied = (await take(randomUUID())) === undefined;
          const material = await take(operation.operationId);
          if (!material) return;
          bytes = Redacted.value(material);
          authorized =
            bytes.toString() === Redacted.value(value) &&
            !JSON.stringify({ operation, material }).includes(
              Redacted.value(value),
            );
          spent = (await take(operation.operationId)) === undefined;
        },
      }),
      Effect.provide(SecretRoot.layer),
    ),
  );
  assert.equal(result === undefined, true);
  assert.equal(audited, true);
  assert.equal(wrongOperationDenied, true);
  assert.equal(authorized, true);
  assert.equal(spent, true);
  assert.equal(
    bytes?.every((byte) => byte === 0),
    true,
  );
});

test("receiver failure and cancellation discard runtime access without leaking diagnostics", async () => {
  const { target, consumer, value, secret } = await setup();
  const reference = {
    environmentId: consumer.environmentId,
    id: secret.id,
    version: 1,
  };
  await Effect.runPromise(
    manageSecret(target, consumer.ownerId, {
      ...reference,
      action: "bind",
      consumer: "runtime",
    }).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
    ),
  );
  const check = (
    runtime: typeof SecretChecks.verifier.runtime,
    signal?: AbortSignal,
  ) =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        ...reference,
        action: "check",
        version: 2,
        consumer: "runtime",
      }).pipe(
        Effect.provideService(SecretChecks, {
          ...SecretChecks.verifier,
          runtime,
        }),
        Effect.provide(SecretRoot.layer),
      ),
      { signal },
    );
  let bytes: Buffer | undefined;
  const failure = await check(async (operation, take) => {
    const material = await take(operation.operationId);
    if (!material) return;
    bytes = Redacted.value(material);
    throw new Error(bytes.toString());
  }).then(
    () => false,
    (error) =>
      !String(error).includes(Redacted.value(value)) &&
      !JSON.stringify(error).includes(Redacted.value(value)),
  );
  assert.equal(failure, true);
  assert.equal(
    bytes?.every((byte) => byte === 0),
    true,
  );

  const abort = new AbortController();
  let readable = async () => false;
  let finish!: () => void;
  const attempt = check(async (operation, take) => {
    readable = async () => (await take(operation.operationId)) !== undefined;
    await new Promise<void>((resolve) => {
      finish = resolve;
      setImmediate(() => abort.abort());
    });
  }, abort.signal);
  await assert.rejects(attempt);
  finish();
  assert.equal(await readable(), false);
});

test("a job check rejects changed consumer metadata and retirement without recording a successful verification", async () => {
  const { target, consumer, siblingId } = await setup();
  const job = { ...target, serviceId: siblingId };
  const { ownerId, environmentId } = consumer;
  const run = (command: Parameters<typeof manageSecret>[2]) =>
    Effect.runPromise(
      manageSecret(job, ownerId, command).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  await run({
    action: "create",
    environmentId,
    name: "TOKEN",
    consumer: "job",
    value: Redacted.make(randomUUID()),
  });
  const {
    items: [item],
  } = await Effect.runPromise(listSecrets(job, ownerId));
  assert.ok(item);
  const command = {
    action: "check",
    environmentId,
    id: item.id,
    version: 1,
    consumer: "job",
  } as const;
  await run(command);
  await db.query(
    `UPDATE "ServiceSecretVersions" SET consumer = 'build' WHERE "secretId" = $1`,
    [item.id],
  );
  await assert.rejects(run({ ...command, consumer: "build" }));
  await assert.rejects(run(command));
  await db.query(
    `UPDATE "ServiceSecretVersions" SET consumer = 'job' WHERE "secretId" = $1`,
    [item.id],
  );
  await db.query(
    `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
    [job.projectId],
  );
  await assert.rejects(run(command));
  const events = await db.query(
    `SELECT consumer FROM "SecretAccessEvents" WHERE "secretId" = $1 AND action = 'verify'`,
    [item.id],
  );
  assert.deepEqual(events.rows, [{ consumer: "job" }]);
});

test("public edits cannot promote a private frontend version or race a private name claim", async () => {
  const { target, consumer, secret, value, inventory } =
    await setup("frontend");
  const { environmentId, ownerId } = consumer;
  const run = (command: Parameters<typeof manageSecret>[2]) =>
    Effect.runPromise(
      manageSecret(target, ownerId, command).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const create = {
    action: "createPublic",
    environmentId,
    name: secret.name,
    value: "London",
  } as const;
  await assert.rejects(run(create));
  await assert.rejects(
    run({
      action: "updatePublic",
      environmentId,
      id: secret.id,
      version: 1,
      value: "London",
    }),
  );
  const name = "VITE_REGION";
  const attempts = await Promise.allSettled([
    run({ ...create, name }),
    run({ action: "create", environmentId, name, consumer: "runtime", value }),
  ]);
  assert.equal(
    attempts.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const { items, publicValues } = await inventory();
  assert.equal(
    [...items, ...publicValues].filter((item) => item.name === name).length,
    1,
  );
  assert.equal(
    publicValues.some((item) => item.name === secret.name),
    false,
  );
  assert.equal(
    JSON.stringify({ items, publicValues }).includes(Redacted.value(value)),
    false,
  );
  assert.equal(await verify(consumer, secret, value), true);
});

test("only the production verifier for this service can recover a value, with a durable audit event", async () => {
  const { target, consumer, siblingId, value, secret } = await setup();
  const read = (identity: typeof consumer) => verify(identity, secret, value);
  assert.equal(await read(consumer), true);
  await assert.rejects(read({ ...consumer, serviceId: siblingId }));
  await assert.rejects(read({ ...consumer, ownerId: randomUUID() }));
  await assert.rejects(read({ ...consumer, environmentId: randomUUID() }));
  await assert.rejects(read({ ...consumer, projectId: target.projectId + 1 }));
  assert.equal(
    (await getEnvVars(target.projectId, "production", consumer.ownerId)).length,
    0,
  );

  const events = await db.query(
    `
    SELECT action, version, "keyVersion" FROM "SecretAccessEvents"
    WHERE "actorId" = $1 AND "serviceId" = $2 AND "secretId" = $3
    ORDER BY "createdAt"
  `,
    [consumer.ownerId, target.serviceId, secret.id],
  );
  assert.deepEqual(events.rows, [
    { action: "create", version: 1, keyVersion: 1 },
    { action: "verify", version: 1, keyVersion: 1 },
  ]);
});

test("simultaneous updates keep one new version and a copied older envelope cannot be used", async () => {
  const { consumer, target, secret, value, inventory } = await setup();
  const replacement = Redacted.make(randomUUID());
  const update = () =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        action: "update",
        environmentId: consumer.environmentId,
        id: secret.id,
        version: secret.version,
        value: replacement,
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const saves = await Promise.allSettled([update(), update()]);
  assert.equal(saves.filter((item) => item.status === "fulfilled").length, 1);
  const {
    items: [latest],
  } = await inventory();
  assert.ok(latest && latest.id === secret.id);
  assert.equal(latest.version, 2);
  const read = (version: number) =>
    verify(consumer, { id: secret.id, version }, replacement);
  await assert.rejects(read(1));
  assert.equal(await read(2), true);

  const storage = await db.query<{ ciphertext: string }>(
    `
    SELECT ciphertext FROM "ServiceSecretVersions" WHERE "secretId" = $1
  `,
    [secret.id],
  );
  const envelopes = storage.rows.map((row) => row.ciphertext);
  assert.equal(new Set(envelopes).size, 2);
  assert.equal(
    envelopes.some(
      (text) =>
        text.includes(Redacted.value(value)) ||
        text.includes(Redacted.value(replacement)),
    ),
    false,
  );
  await db.query(
    `
    UPDATE "ServiceSecretVersions" SET ciphertext = (
      SELECT ciphertext FROM "ServiceSecretVersions" WHERE "secretId" = $1 AND version = 1
    ) WHERE "secretId" = $1 AND version = 2
  `,
    [secret.id],
  );
  await assert.rejects(read(2));
});

test("a failed audit, wrong key, foreign scope or retired project cannot release a value", async () => {
  const { target, consumer, secret, inventory } = await setup();
  const read = () => verify(consumer, secret);
  const update = () =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        action: "update",
        environmentId: consumer.environmentId,
        id: secret.id,
        version: secret.version,
        value: Redacted.make(randomUUID()),
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  const root = process.env.ENV_ENCRYPTION_KEY!;
  try {
    process.env.ENV_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    await assert.rejects(read());
    await assert.rejects(update());
    process.env.ENV_ENCRYPTION_KEY = root + "0";
    await assert.rejects(update());
  } finally {
    process.env.ENV_ENCRYPTION_KEY = root;
  }

  await db.query(
    `ALTER TABLE "SecretAccessEvents" ADD CONSTRAINT no_audit CHECK (false) NOT VALID`,
  );
  try {
    await assert.rejects(read());
    await assert.rejects(update());
  } finally {
    await db.query(`ALTER TABLE "SecretAccessEvents" DROP CONSTRAINT no_audit`);
  }
  assert.equal((await inventory()).items[0]?.version, 1);
  await db.query("SELECT pg_advisory_lock(2222, $1)", [target.projectId]);
  try {
    await assert.rejects(read());
    await assert.rejects(update());
  } finally {
    await db.query("SELECT pg_advisory_unlock(2222, $1)", [target.projectId]);
  }
  await db.query(
    `UPDATE "ProjectServices" SET "createdBy" = 'different' WHERE id = $1`,
    [target.serviceId],
  );
  await assert.rejects(read());
  await assert.rejects(update());
  await db.query(
    `UPDATE "ProjectServices" SET "createdBy" = $2 WHERE id = $1`,
    [target.serviceId, consumer.ownerId],
  );
  await read();
  await db.query(
    `UPDATE "Projects" SET "resourceStatus" = 'inactive' WHERE id = $1`,
    [target.projectId],
  );
  await assert.rejects(read());
  await assert.rejects(update());
  await assert.rejects(inventory());
});

test("copying another secret's ciphertext or changing key metadata blocks access and replacement", async () => {
  const { target, consumer, secret, inventory } = await setup();
  const save = (
    command:
      | { action: "create"; name: string }
      | { action: "update"; id: string; version: number },
  ) =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        ...command,
        environmentId: consumer.environmentId,
        value: Redacted.make(randomUUID()),
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  await save({ action: "create", name: "OTHER" });
  const other = (await inventory()).items.find((item) => item.name === "OTHER");
  assert.ok(other);
  const read = () => verify(consumer, secret);
  await db.query(
    `UPDATE "ServiceSecretVersions" SET "keyVersion" = 2 WHERE "secretId" = $1`,
    [secret.id],
  );
  await assert.rejects(read());
  await db.query(
    `
    UPDATE "ServiceSecretVersions" SET "keyVersion" = 1, ciphertext = (
      SELECT ciphertext FROM "ServiceSecretVersions" WHERE "secretId" = $2
    ) WHERE "secretId" = $1
  `,
    [secret.id, other.id],
  );
  await assert.rejects(read());
  await assert.rejects(
    save({ action: "update", id: secret.id, version: secret.version }),
  );
  const { items } = await inventory();
  assert.equal(items.find((item) => item.id === secret.id)?.version, 1);
});
