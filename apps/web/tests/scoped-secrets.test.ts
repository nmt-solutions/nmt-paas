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
const { listSecrets, manageSecret, SecretRoot, SecretChecks } =
  await import("../src/services/scoped-secrets");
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
          const value = take(operation.operationId);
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
          wrongOperationDenied = take(randomUUID()) === undefined;
          const material = take(operation.operationId);
          if (!material) return;
          bytes = Redacted.value(material);
          authorized =
            bytes.toString() === Redacted.value(value) &&
            !JSON.stringify({ operation, material }).includes(
              Redacted.value(value),
            );
          spent = take(operation.operationId) === undefined;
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
    const material = take(operation.operationId);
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
  let readable = () => false;
  let finish!: () => void;
  const attempt = check(async (operation, take) => {
    readable = () => take(operation.operationId) !== undefined;
    await new Promise<void>((resolve) => {
      finish = resolve;
      setImmediate(() => abort.abort());
    });
  }, abort.signal);
  await assert.rejects(attempt);
  finish();
  assert.equal(readable(), false);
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
