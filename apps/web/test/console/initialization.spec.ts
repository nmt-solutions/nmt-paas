import { expect } from "@playwright/test";
import { openConsole, test, verifyAdmin } from "./fixture";
import {
  runtimeId,
  siblingId,
  targetId,
  recoveryId,
  recoveryRuntime,
  fenceId,
  fenceRuntime,
  scopeId,
  scopeRuntime,
} from "./providers";
import type { PGlite } from "@electric-sql/pglite";

test.setTimeout(120_000);
test.use({ integrations: "secrets" });

test.afterEach(({ consoleApp }) => {
  consoleApp.host.permissions.clear();
});

async function register(
  db: PGlite,
  id = 3,
  target = targetId,
  runtime = runtimeId,
) {
  const deployment = id * 10 + 1;
  await db.exec(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (${id}, 'Sandbox', 'user_owner', 'user_owner');
    INSERT INTO "Apps" (id, "appName", "projectId", "gitProvider", "repoId", "createdBy")
    VALUES (${id}, 'disposable', ${id}, 'github', 3, 'user_owner');
    INSERT INTO "Deployments" (id, "appId", "repoId", branch, commit, status, env, "userId", "createdBy")
    VALUES (${deployment}, ${id}, 3, 'main', 'obsolete', 'success', 'production', 'user_owner', 'user_owner');
    INSERT INTO "EnvVars" ("projectId", key, "encryptedValue", env, "createdBy")
    VALUES (${id}, 'SECRET', 'credential-canary', 'production', 'user_owner');
    INSERT INTO "ServiceClientCredentials"
      ("projectId", "serviceId", "ownerId", environment, operation, verifier, "expiresAt")
    VALUES (${id}, ${id}, 'user_owner', 'production', 'status', repeat('a', 64), now() + interval '1 day');
    INSERT INTO "DisposableTargets" (id, "databaseName", "clusterId", "hostId", "projectId", "ownerId", inventory)
    SELECT '${target}', current_database(), system_identifier::text, 'test-host', ${id}, 'user_owner',
      '{"apps":[{"id":${id},"deployments":[${deployment}]}],"artifacts":[{"kind":"runtime","id":"${runtime}","deploymentId":${deployment}}]}'
    FROM pg_control_system();
  `);
}

test("an operator cannot initialize an unregistered database", async ({
  page,
  consoleApp,
}) => {
  consoleApp.host.permissions.add("admin");
  await openConsole(page, consoleApp.origin);
  await page.getByRole("link", { name: "Admin" }).click();
  await expect(page.getByText("No disposable targets registered.")).toBeVisible(
    {
      timeout: 15_000,
    },
  );
  await expect(page.getByRole("button", { name: "Initialize" })).toHaveCount(0);
});

test("an operator initializes the approved project and sees the saved result and surviving resources", async ({
  page,
  consoleApp: { host, db, origin },
}) => {
  await register(db);
  await db.exec(`
    INSERT INTO "UserAccounts" ("ownerId", plan) VALUES ('user_owner','Free')
      ON CONFLICT DO NOTHING;
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
      VALUES (3,'Test service','frontend','user_owner');
    INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","serviceId",
      "environmentId",workload,hardware,state,deadline,plan)
    SELECT s."createdBy",gen_random_uuid(),p.id,s.id,p."productionEnvironmentId",
      'frontend','{}','waiting',now()+interval '15 minutes','Free'
    FROM "Projects" p JOIN "ProjectServices" s ON s."projectId"=p.id WHERE p.id=3;
  `);
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const target = page.getByRole("region", { name: "Project #3" });
  await expect(target).toContainText("test-host");
  const inspect = page.getByRole("button", { name: "Inspect", exact: true });
  await expect(page.getByText("No approved runtimes.")).toBeVisible();
  await expect(inspect).toHaveCount(0);
  await db.exec(
    'UPDATE "Deployments" SET "executionComplete" = true WHERE id = 31',
  );
  await page.reload();
  await expect(inspect).toBeVisible();
  await target.getByRole("button", { name: "Initialize" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove test data" })
    .click();
  const code = page.getByLabel("Authenticator code");
  await expect(code).toBeVisible();
  expect(host.containers.has(runtimeId)).toBe(true);
  await code.fill("000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByText("Check the code and try again.")).toBeVisible();
  expect(host.containers.has(runtimeId)).toBe(true);
  await page.reload();
  await expect(target).toContainText("Registered for initialization");
  await target.getByRole("button", { name: "Initialize" }).click();
  await page.getByRole("button", { name: "Remove test data" }).click();
  await code.fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(target).toContainText("Initialization complete");
  await expect(inspect).toHaveCount(0);
  await page.reload();
  await expect(target).toContainText("Initialization complete");
  await expect(target).toContainText("2 projects");
  await expect(target).toContainText("1 container");
  await expect(target).toContainText("1 volume");
  await target.getByText("Target details").click();
  await expect(target.getByText(/Removed 2 credentials/)).toBeVisible();
  await expect(target).not.toContainText("credential-canary");
  expect([...host.containers]).toEqual([siblingId]);
  expect([...host.volumes]).toEqual(["finance-db"]);
  await page.goto(`${origin}/projects`);
  await expect(page.getByRole("link", { name: /catalog/ })).toBeVisible();
  await expect(page.getByText("Sandbox")).toHaveCount(0);
  await page.goto(`${origin}/projects/3/apps/3`);
  await expect(
    page.getByRole("heading", { name: "Application unavailable" }),
  ).toBeVisible();
});

test("an operator can reconcile a lost host response from the same report on a phone", async ({
  page,
  consoleApp: { host, db, origin },
}) => {
  await register(db, 4, recoveryId, recoveryRuntime);
  host.permissions.add("admin");
  host.containers.add(recoveryRuntime);
  host.loseReply.add(recoveryId);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const target = page.getByRole("region", { name: "Project #4" });
  await target.getByRole("button", { name: "Initialize" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove test data" })
    .click();
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(target).toContainText("Recovery required");
  expect(host.containers.has(recoveryRuntime)).toBe(false);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(target).toContainText("Recovery required");
  await expect(target).toContainText("1 artifact unconfirmed");
  await target.getByText("Target details").click();
  await expect(target.getByText(recoveryId, { exact: false })).toBeVisible();
  await expect(
    target.getByText(recoveryRuntime, { exact: false }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await target.getByRole("button", { name: "Retry cleanup" }).click();
  await expect(target).toContainText("Initialization complete");
  await page.reload();
  await expect(target).toContainText("Initialization complete");
  expect(host.containers.has(siblingId)).toBe(true);
});

test("the persistence boundary keeps stale work fenced while cleanup is uncertain and after recovery", async ({
  page,
  consoleApp: { host, db, origin },
}) => {
  await register(db, 5, fenceId, fenceRuntime);
  host.permissions.add("admin");
  host.containers.add(fenceRuntime);
  host.loseReply.add(fenceId);
  const dispatch = (deployment: number) => `
    INSERT INTO "DeploymentDispatches" ("deploymentId", "userId", "submissionId", "requestHash", state)
    VALUES (${deployment}, 'user_owner', '7548ca6a-d563-4c60-a294-a9020aeadd7f', 'test', 'dispatched')`;
  const domain = (app: number) => `
    INSERT INTO "AppDomains" ("appId", domain, env, "userId", "createdBy")
    VALUES (${app}, 'test.example.invalid', 'production', 'user_owner', 'user_owner')`;
  await db.exec(`${dispatch(51)}; ${domain(5)};`);
  await db.exec(`
    WITH service AS (
      INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy")
      VALUES (5,'frontend','Books','user_owner') RETURNING id
    ), claim AS (
      INSERT INTO "ServiceDomains" ("projectId","ownerId","environmentId","serviceId",domain)
      SELECT 5,'user_other',p."productionEnvironmentId",s.id,'books.customer.test'
      FROM service s CROSS JOIN "Projects" p WHERE p.id=5 RETURNING id,domain
    )
    INSERT INTO "DomainNames" ("serviceDomainId",domain,"verifiedAt")
    SELECT id,domain,now() FROM claim
  `);
  await openConsole(page, origin);
  await verifyAdmin(page, origin);
  const initialize = () =>
    page.request.post(`${origin}/api/trpc/admin.initialize`, {
      headers: { Origin: origin },
      data: { json: { targetId: fenceId } },
    });
  expect((await initialize()).status()).toBe(412);
  await db.exec(
    `UPDATE "ServiceDomains" SET "ownerId"='user_owner' WHERE "projectId"=5`,
  );
  expect((await initialize()).status()).toBe(200);
  expect(
    (await page.request.get(`${origin}/api/apps/5/runtime-logs`)).status(),
  ).toBe(404);
  await expect(db.exec(domain(1))).rejects.toThrow(/fenced/);
  const oldServiceName = domain(1).replace(
    "test.example.invalid",
    "BOOKS.customer.test.",
  );
  await expect(db.exec(oldServiceName)).rejects.toThrow(/fenced/);
  expect((await initialize()).status()).toBe(200);
  await db.exec(oldServiceName);
  await db.exec(domain(1));
  await expect(db.exec(dispatch(11))).rejects.toThrow(/fenced/);
  await expect(
    db.exec(`
    INSERT INTO "Deployments" (id, "appId", "repoId", branch, commit, env, "userId", "createdBy")
    VALUES (51, 1, 1, 'main', 'fresh', 'production', 'user_owner', 'user_owner')`),
  ).rejects.toThrow(/fenced/);
  await expect(
    db.exec(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (5, 'fresh', 'user_owner', 'user_owner')`),
  ).rejects.toThrow(/fenced/);
  await expect(
    db.exec(`
    INSERT INTO "Apps" (id, "appName", "projectId", "gitProvider", "repoId", "createdBy")
    VALUES (5, 'fresh', 1, 'github', 1, 'user_owner')`),
  ).rejects.toThrow(/fenced/);
});

test("only operators can read reports or start cleanup, even with a known target ID", async ({
  page,
  consoleApp: { origin },
}) => {
  const endpoint = `${origin}/api/trpc/admin`;
  const start = () =>
    page.request.post(`${endpoint}.initialize`, {
      headers: { Origin: origin },
      data: { json: { targetId } },
    });
  expect((await start()).status()).toBe(401);
  await openConsole(page, origin);
  expect((await start()).status()).toBe(403);
  expect((await page.request.get(`${endpoint}.targets`)).status()).toBe(403);
  await expect(
    page.getByRole("button", { name: /Console Owner/ }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await page.goto(`${origin}/admin`);
  await expect(page.getByText("Operator access required.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Initialize" })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(targetId);
});

test("an operator cannot broaden or retarget an approval, and conflicting ownership rolls back", async ({
  page,
  consoleApp: { host, db, origin, custody },
}) => {
  await register(db, 6, scopeId, scopeRuntime);
  host.permissions.add("admin");
  host.containers.add(scopeRuntime);
  await openConsole(page, origin);
  await verifyAdmin(page, origin);
  const start = (input: object) =>
    page.request.post(`${origin}/api/trpc/admin.initialize`, {
      headers: { Origin: origin },
      data: { json: input },
    });
  const selected = { targetId: scopeId };
  expect((await start({ ...selected, projectId: 1 })).status()).toBe(400);
  expect(
    (
      await start({ targetId: "7614946e-112b-46b0-ad65-808306390ac9" })
    ).status(),
  ).toBe(412);
  await db.exec(
    `UPDATE "EnvVars" SET "createdBy" = 'user_other' WHERE "projectId" = 6`,
  );
  expect((await start(selected)).status()).toBe(412);
  await page.goto(`${origin}/projects/6/apps/6`);
  await expect(page.getByText("Commit obsolete")).toBeVisible();
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "EnvVars" SET "createdBy" = 'user_owner' WHERE "projectId" = 6`,
  );
  await db.exec(
    `UPDATE "ServiceClientCredentials" SET "ownerId" = 'user_other' WHERE "projectId" = 6`,
  );
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "ServiceClientCredentials" SET "ownerId" = 'user_owner' WHERE "projectId" = 6`,
  );
  await db.exec(`
    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
    VALUES (6, 'job', 'Nightly report', 'user_other')
  `);
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "ProjectServices" SET "createdBy" = 'user_owner' WHERE "projectId" = 6`,
  );
  // A restore can predate the first secret. Never drop the project while
  // independent custody still authorizes a version absent from the inventory.
  const service = await db.query<{ id: string; environmentId: string }>(`
    SELECT s.id, p."productionEnvironmentId" AS "environmentId"
    FROM "ProjectServices" s JOIN "Projects" p ON p.id = s."projectId"
    WHERE p.id = 6
  `);
  const missing = await custody!.query<{ id: string }>(
    `INSERT INTO "SecretAuthority" (id, "ownerId", "projectId", "serviceId", "environmentId", name, version, "keyVersion", "operationId", ciphertext)
     VALUES (gen_random_uuid(), 'user_owner', 6, $1, $2, 'MISSING', 1, 1, gen_random_uuid(), 'fixture')
     RETURNING id`,
    [service.rows[0]!.id, service.rows[0]!.environmentId],
  );
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  // A trusted operator reconciles the missing entry before retrying.
  const reconciliation = await custody!.query(
    `UPDATE "SecretAuthority" SET "revokedAt" = now(), ciphertext = NULL
     WHERE id = $1 AND "revokedAt" IS NULL RETURNING id`,
    [missing.rows[0]!.id],
  );
  expect(reconciliation.rows).toHaveLength(1);
  await db.exec(`
    WITH secret AS (
      INSERT INTO "ServiceSecrets" ("projectId", "serviceId", "environmentId", "ownerId", name, version)
      SELECT p.id, s.id, p."productionEnvironmentId", 'user_other', 'TOKEN', 2
      FROM "ProjectServices" s JOIN "Projects" p ON p.id = s."projectId"
      WHERE p.id = 6 RETURNING id
    )
    INSERT INTO "ServiceSecretVersions" ("secretId", version, "keyVersion", ciphertext)
    SELECT id, n, 1, 'fixture' FROM secret CROSS JOIN generate_series(1, 2) n
  `);
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "ServiceSecrets" SET "ownerId" = 'user_owner' WHERE "projectId" = 6`,
  );
  const {
    rows: [secret],
  } = await db.query<{ id: string; serviceId: string; environmentId: string }>(
    `SELECT id, "serviceId", "environmentId" FROM "ServiceSecrets" WHERE "projectId" = 6`,
  );
  await custody!.query(
    `
    INSERT INTO "SecretAuthority" (id, "ownerId", "projectId", "serviceId", "environmentId", name, version, "keyVersion", "operationId", ciphertext)
    VALUES ($1, 'user_owner', 6, $2, $3, 'TOKEN', 2, 1, gen_random_uuid(), 'fixture')
  `,
    [secret!.id, secret!.serviceId, secret!.environmentId],
  );
  const removed = async () => {
    const { rows } = await custody!.query(
      `SELECT id FROM "SecretAuthority"
      WHERE id = $1 AND "revokedAt" IS NOT NULL AND ciphertext IS NULL`,
      [secret!.id],
    );
    return rows.length === 1;
  };
  await db.exec(`
    WITH frontend AS (
      INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
      VALUES (6, 'frontend', 'Shop', 'user_owner') RETURNING id
    )
    INSERT INTO "FrontendConfiguration" ("projectId", "serviceId", "environmentId", "ownerId", name, value)
    SELECT 6, frontend.id, p."productionEnvironmentId", 'user_other', 'REGION', 'Mumbai'
    FROM frontend CROSS JOIN "Projects" p WHERE p.id = 6
  `);
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "FrontendConfiguration" SET "ownerId" = 'user_owner' WHERE "projectId" = 6`,
  );
  await db.exec(`
    WITH target AS (
      INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
      VALUES (6, 'backend', 'Inventory', 'user_owner') RETURNING id
    )
    INSERT INTO "ServiceBindings" ("projectId","sourceId","targetId","environmentId","ownerId",port,version,enabled)
    SELECT 6, s.id, target.id, p."productionEnvironmentId", 'user_other', 8080, 1, true
    FROM target CROSS JOIN "ProjectServices" s JOIN "Projects" p ON p.id=s."projectId"
    WHERE p.id = 6 AND s.kind = 'frontend'
  `);
  expect((await start(selected)).status()).toBe(412);
  expect(host.containers.has(scopeRuntime)).toBe(true);
  await db.exec(
    `UPDATE "ServiceBindings" SET "ownerId" = 'user_owner' WHERE "projectId" = 6`,
  );
  expect(await removed()).toBe(false);
  await expect(
    db.exec(
      `UPDATE "DisposableTargets" SET "hostId" = 'replacement' WHERE "projectId" = 6`,
    ),
  ).rejects.toThrow(/immutable/);
  const results = await Promise.all([start(selected), start(selected)]);
  expect(results.map((result) => result.status())).toEqual([200, 200]);
  await page.goto(`${origin}/admin`);
  await expect(page.getByRole("region", { name: "Project #6" })).toContainText(
    "Initialization complete",
  );
  const target = page.getByRole("region", { name: "Project #6" });
  await target.getByText("Target details").click();
  await expect(target).toContainText("Removed 3 credentials");
  expect(await removed()).toBe(true);
  expect(host.containers.has(scopeRuntime)).toBe(false);
});

test("copied approvals on another database or cluster cannot initialize projects", async ({
  page,
  consoleApp: { host, db, origin },
}) => {
  await db.exec(`
    INSERT INTO "DisposableTargets" (id, "databaseName", "clusterId", "hostId", "projectId", "ownerId", inventory)
    SELECT '6f5d2d69-f41a-4303-b51d-38377e8c2d4b', 'other_db', system_identifier::text,
      'test-host', 7, 'user_owner', '{"apps":[],"artifacts":[]}' FROM pg_control_system();
    INSERT INTO "DisposableTargets" (id, "databaseName", "clusterId", "hostId", "projectId", "ownerId", inventory)
    VALUES ('daf25b55-66f9-4ddb-8997-3427e3088c92', current_database(), 'another_cluster',
      'test-host', 8, 'user_owner', '{"apps":[],"artifacts":[]}');
  `);
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  for (const project of [7, 8]) {
    const target = page.getByRole("region", { name: `Project #${project}` });
    await expect(target).toContainText("Database identity mismatch");
    await expect(
      target.getByRole("button", { name: "Initialize" }),
    ).toHaveCount(0);
  }
  await verifyAdmin(page, origin);
  const response = await page.request.post(
    `${origin}/api/trpc/admin.initialize`,
    {
      headers: { Origin: origin },
      data: { json: { targetId: "6f5d2d69-f41a-4303-b51d-38377e8c2d4b" } },
    },
  );
  expect(response.status()).toBe(412);
  expect(host.containers.has(siblingId)).toBe(true);
});
