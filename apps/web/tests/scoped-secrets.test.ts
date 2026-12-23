import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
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
after(() => db.end());

Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  DEV_DATABASE_URL: connectionString,
  PROD_DATABASE_URL: "postgres://fixture@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
  ENV_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
});
const { listSecrets, manageSecret, readSecret, SecretRoot } =
  await import("../src/services/scoped-secrets");
const { getEnvVars } = await import("@repo/database/access-layer/env-vars.dal");

async function setup() {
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
    VALUES ($1, 'backend', 'Orders', $2), ($1, 'job', 'Invoices', $2) RETURNING id
  `,
    [project.id, ownerId],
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
    kind: "service-verification" as const,
  };
  const value = Redacted.make(randomUUID());
  await Effect.runPromise(
    manageSecret(target, ownerId, {
      action: "create",
      environmentId,
      name: "TOKEN",
      value,
    }).pipe(Effect.provide(SecretRoot.layer)),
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

test("only the production verifier for this service can recover a value, with a durable audit event", async () => {
  const { target, consumer, siblingId, value, secret } = await setup();
  const read = (identity: typeof consumer) =>
    Effect.runPromise(
      readSecret(identity, secret).pipe(Effect.provide(SecretRoot.layer)),
    );
  const result = await read(consumer);
  assert.equal(Redacted.value(result) === Redacted.value(value), true);
  assert.equal(JSON.stringify(result).includes(Redacted.value(value)), false);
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
      }).pipe(Effect.provide(SecretRoot.layer)),
    );
  const saves = await Promise.allSettled([update(), update()]);
  assert.equal(saves.filter((item) => item.status === "fulfilled").length, 1);
  const {
    items: [latest],
  } = await inventory();
  assert.ok(latest && latest.id === secret.id);
  assert.equal(latest.version, 2);
  const read = (version: number) =>
    Effect.runPromise(
      readSecret(consumer, { id: secret.id, version }).pipe(
        Effect.provide(SecretRoot.layer),
      ),
    );
  await assert.rejects(read(1));
  assert.equal(
    Redacted.value(await read(2)) === Redacted.value(replacement),
    true,
  );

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
  const read = () =>
    Effect.runPromise(
      readSecret(consumer, secret).pipe(Effect.provide(SecretRoot.layer)),
    );
  const update = () =>
    Effect.runPromise(
      manageSecret(target, consumer.ownerId, {
        action: "update",
        environmentId: consumer.environmentId,
        id: secret.id,
        version: secret.version,
        value: Redacted.make(randomUUID()),
      }).pipe(Effect.provide(SecretRoot.layer)),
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
      }).pipe(Effect.provide(SecretRoot.layer)),
    );
  await save({ action: "create", name: "OTHER" });
  const other = (await inventory()).items.find((item) => item.name === "OTHER");
  assert.ok(other);
  const read = () =>
    Effect.runPromise(
      readSecret(consumer, secret).pipe(Effect.provide(SecretRoot.layer)),
    );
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
