import { expect, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { signIn, test } from "./fixture";

test.setTimeout(120_000);
test.use({ trace: "off", screenshot: "off", video: "off" });

test.beforeEach(async ({ consoleApp: { db } }) => {
  // This worker reuses one synthetic account. Keep the requests of previous
  // journeys out of this one's rolling minute without changing its allowance.
  await db.exec(`UPDATE "UserAccounts" SET "managementWindow" = '[]'::jsonb
    WHERE "ownerId" = 'user_owner'`);
  await db.exec(`DELETE FROM "ServiceClientCredentials"
    WHERE "projectId" = 1 AND "serviceId" = 1 AND "ownerId" = 'user_owner'`);
});

async function openAccess(page: Page) {
  await page.getByRole("tab", { name: "Access" }).click({ timeout: 15_000 });
  return page.getByRole("region", { name: "Client credential" });
}

test("an owner can copy a scoped credential once and inspect it after reload", async ({
  page,
  consoleApp,
}) => {
  // Never put the disposable secret on the machine's clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text: string) {
          if (text.length < 40) throw new Error("Missing credential");
        },
      },
    });
  });
  await signIn(page, consoleApp.origin);
  const panel = await openAccess(page);
  await expect(panel).toContainText("Studio · Production · catalog");
  await expect(panel).toContainText("Read deployment status");
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Copy secret" }).click();
  await expect(dialog).toContainText("Copied");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Active");
  await expect(panel).toContainText("Last usedNever");
  await expect(panel.getByRole("time")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Copy secret" })).toHaveCount(
    0,
  );
});

test("a client reads only the latest owned production status and the owner sees last use", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  const panel = await openAccess(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Check access" })
    .click({ timeout: 5_000 });
  await expect(dialog).toContainText("Deployment #11 · Container started");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Active");
  await expect(panel).not.toContainText("Never");
  await expect(panel.getByRole("time")).toHaveCount(2);
});

const catalog = "/api/projects/1/services/1";
const statusPath = catalog + "/production/status";
const managementPath = catalog + "/credential";

async function receiveSecret(page: Page) {
  const response = await page.waitForResponse(
    (response) =>
      response.url().endsWith(managementPath) &&
      response.request().method() === "POST",
  );
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const { secret } = await response.json();
  if (!secret) throw new Error("Missing one-time secret");
  return secret as string;
}

// Use a cookie-free client. Keep bearer headers out of Playwright's request logs.
function requestAsClient(origin: string, secret: string, path = statusPath) {
  return fetch(origin + path, {
    headers: { Authorization: `Bearer ${secret}` },
    redirect: "error",
  });
}

test("rotation replaces the active credential and starts a new last-use record", async ({
  page,
  consoleApp: { origin },
}) => {
  await signIn(page, origin);
  const panel = await openAccess(page);
  const issued = receiveSecret(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const original = await issued;
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).click();
  expect((await requestAsClient(origin, original)).status).toBe(200);
  await panel.getByRole("button", { name: "Rotate" }).click({ timeout: 5_000 });
  await dialog.getByRole("button", { name: "Rotate credential" }).click();
  await expect(dialog).toContainText("Save your secret");
  expect((await requestAsClient(origin, original)).status).toBe(403);
  await dialog.getByRole("button", { name: "Check access" }).click();
  await expect(dialog).toContainText("Deployment #11 · Container started");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Rotated");
  await expect(panel).not.toContainText("Never");
});

test("revocation persists and ends access even after a new issue on a phone", async ({
  page,
  consoleApp: { origin },
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page, origin);
  const panel = await openAccess(page);
  const issued = receiveSecret(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const secret = await issued;
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).click();
  expect((await requestAsClient(origin, secret)).status).toBe(200);
  await panel.getByRole("button", { name: "Revoke" }).click({ timeout: 5_000 });
  await dialog.getByRole("button", { name: "Revoke credential" }).click();
  await expect(panel).toContainText("Revoked");
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Revoked");
  await expect(panel).not.toContainText("Never");
  expect((await requestAsClient(origin, secret)).status).toBe(403);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(panel).toContainText("Active");
  await expect(panel).toContainText("Never");
  expect((await requestAsClient(origin, secret)).status).toBe(403);
});

test("an expired client is denied without recording a use and can be replaced", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await signIn(page, origin);
  const panel = await openAccess(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Save your secret");
  await db.exec(`UPDATE "ServiceClientCredentials"
    SET "issuedAt" = now() - interval '31 days', "expiresAt" = now() - interval '1 day'
    WHERE "projectId" = 1 AND "serviceId" = 1 AND "ownerId" = 'user_owner'`);
  await dialog.getByRole("button", { name: "Check access" }).click();
  await expect(dialog).toContainText("Access denied.");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Expired");
  await expect(panel).toContainText("Never");
  await panel.getByRole("button", { name: "Issue credential" }).click();
  await expect(dialog).toContainText("Save your secret");
  await dialog.getByRole("button", { name: "Check access" }).click();
  await expect(dialog).toContainText("Deployment #11 · Container started");
});

test("foreign and out-of-scope requests leave the displayed last use unchanged", async ({
  page,
  consoleApp: { origin },
}) => {
  await signIn(page, origin);
  const panel = await openAccess(page);
  const issued = receiveSecret(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const secret = await issued;
  await page.getByRole("button", { name: "Done" }).click();
  for (const path of [
    "/api/projects/2/services/2/production/status",
    "/api/projects/2/services/1/production/status",
    "/api/projects/1/services/2/production/status",
    catalog + "/preview/status",
    catalog + "/production/logs",
    statusPath + "?operation=logs",
  ]) {
    const denied = await requestAsClient(origin, secret, path);
    expect(denied.status, path).toBe(403);
    expect((await denied.text()).length).toBe(0);
  }
  await page.reload();
  await openAccess(page);
  await expect(panel).toContainText("Never");
  const allowed = await requestAsClient(origin, secret);
  expect(allowed.headers.get("cache-control")).toContain("no-store");
  const status = await allowed.json();
  expect(Object.keys(status)).toEqual(["deployment"]);
  expect(Object.keys(status.deployment).sort()).toEqual([
    "deploymentId",
    "status",
  ]);
  expect(status.deployment.deploymentId).toBe(11);
  expect(status.deployment.status).toBe("success");
});

function manage(
  page: Page,
  origin: string,
  data: unknown,
  path = managementPath,
) {
  return page.request.post(origin + path, {
    headers: { Origin: origin },
    data,
  });
}

test("only the owner can manage the credential and the client cannot act as a console user", async ({
  page,
  consoleApp: { origin, host },
}) => {
  const issue = { action: "issue" };
  expect((await manage(page, origin, issue)).status()).toBe(401);
  await signIn(page, origin);
  const foreign = "/api/projects/2/services/2/credential";
  expect((await manage(page, origin, issue, foreign)).status()).toBe(404);
  expect((await page.request.get(origin + foreign)).status()).toBe(404);
  const crossOrigin = await page.request.post(origin + managementPath, {
    data: issue,
    headers: { Origin: "https://app.example.invalid" },
  });
  expect(crossOrigin.status()).toBe(403);
  for (const extra of [
    { operation: "deploy" },
    { environment: "preview" },
    { role: "worker" },
    { kind: "execution" },
  ]) {
    expect((await manage(page, origin, { ...issue, ...extra })).status()).toBe(
      400,
    );
  }
  const malformed = await page.request.post(origin + managementPath, {
    headers: { Origin: origin, "Content-Type": "application/json" },
    data: "{",
  });
  expect(malformed.status()).toBe(400);
  const response = await manage(page, origin, issue);
  expect(response.status()).toBe(200);
  const { secret } = await response.json();
  expect((await requestAsClient(origin, secret, managementPath)).status).toBe(
    401,
  );
  expect(
    (await requestAsClient(origin, secret, "/api/trpc/account.plan")).status,
  ).toBe(401);
  expect(
    (await requestAsClient(origin, secret, "/api/apps/1/runtime-logs")).status,
  ).toBe(401);
  expect((await page.request.get(origin + statusPath)).status()).toBe(403);
  expect((await requestAsClient(origin, host.apiKey)).status).toBe(403);
  expect((await requestAsClient(origin, secret)).status).toBe(200);
});

test("the storage adapter retains a one-way verifier and exposes only bounded metadata", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await signIn(page, origin);
  const issued = await manage(page, origin, { action: "issue" });
  expect(issued.status()).toBe(200);
  const { secret } = await issued.json();
  const { rows } = await db.query<{ verifier: string }>(
    `SELECT * FROM "ServiceClientCredentials"
     WHERE "projectId" = 1 AND "serviceId" = 1 AND "ownerId" = 'user_owner'`,
  );
  expect(rows.length).toBe(1);
  expect(JSON.stringify(rows).includes(secret)).toBe(false);
  const digest = createHash("sha256").update(secret).digest("hex");
  expect(rows[0]!.verifier === digest).toBe(true);
  const metadata = await page.request.get(origin + managementPath);
  const body = await metadata.text();
  expect(body.includes(secret)).toBe(false);
  expect(body.includes(rows[0]!.verifier)).toBe(false);
  const { credential } = JSON.parse(body);
  expect(credential.projectId).toBe(1);
  expect(credential.serviceId).toBe(1);
  expect(credential.environment).toBe("production");
  expect(credential.operation).toBe("status");
  expect(
    Date.parse(credential.expiresAt) - Date.parse(credential.issuedAt),
  ).toBe(2_592_000_000);
});

test("concurrent rotations have one winner and a stale revocation cannot disable it", async ({
  page,
  consoleApp: { origin },
}) => {
  await signIn(page, origin);
  const issued = await manage(page, origin, { action: "issue" });
  const { credential, secret } = await issued.json();
  const rotate = { action: "rotate", id: credential.id };
  const responses = await Promise.all([
    manage(page, origin, rotate),
    manage(page, origin, rotate),
  ]);
  expect(responses.map((response) => response.status()).sort()).toEqual([
    200, 409,
  ]);
  const rejected = responses.find((response) => response.status() === 409)!;
  expect(Object.keys(await rejected.json())).toHaveLength(0);
  const winner = responses.find((response) => response.status() === 200)!;
  const replacement = await winner.json();
  const stale = await manage(page, origin, {
    action: "revoke",
    id: credential.id,
  });
  expect(stale.status()).toBe(409);
  expect((await requestAsClient(origin, secret)).status).toBe(403);
  expect((await requestAsClient(origin, replacement.secret)).status).toBe(200);
});

test("a change of owner or retirement ends client access to an existing service", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await signIn(page, origin);
  const issued = await manage(page, origin, { action: "issue" });
  const { secret } = await issued.json();
  expect((await requestAsClient(origin, secret)).status).toBe(200);
  try {
    await db.exec(`UPDATE "Projects" SET "userId" = 'user_other' WHERE id = 1`);
    expect((await requestAsClient(origin, secret)).status).toBe(403);
    expect((await page.request.get(origin + managementPath)).status()).toBe(
      404,
    );
    await db.exec(`UPDATE "Projects" SET "userId" = 'user_owner' WHERE id = 1;
      UPDATE "Apps" SET "resourceStatus" = 'inactive' WHERE id = 1`);
    expect((await requestAsClient(origin, secret)).status).toBe(403);
    expect((await manage(page, origin, { action: "issue" })).status()).toBe(
      404,
    );
  } finally {
    await db.exec(`UPDATE "Projects" SET "userId" = 'user_owner' WHERE id = 1;
      UPDATE "Apps" SET "resourceStatus" = 'active' WHERE id = 1`);
  }
});

test("a failed last-use write withholds status and the owner can refresh after recovery", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await signIn(page, origin);
  const panel = await openAccess(page);
  const issued = receiveSecret(page);
  await panel.getByRole("button", { name: "Issue credential" }).click();
  const secret = await issued;
  const dialog = page.getByRole("dialog");
  await db.exec(`ALTER TABLE "ServiceClientCredentials"
    ADD CONSTRAINT block_usage CHECK ("lastUsedAt" IS NULL)`);
  try {
    await dialog.getByRole("button", { name: "Check access" }).click();
    await expect(dialog).toContainText("Could not check access.");
    const denied = await requestAsClient(origin, secret);
    expect(denied.status).toBe(503);
    expect((await denied.text()).length).toBe(0);
  } finally {
    await db.exec(
      'ALTER TABLE "ServiceClientCredentials" DROP CONSTRAINT block_usage',
    );
  }
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(panel).toContainText("Never");
  expect((await requestAsClient(origin, secret)).status).toBe(200);
  await panel
    .getByRole("button", { name: "Refresh" })
    .click({ timeout: 5_000 });
  await expect(panel.getByRole("time")).toHaveCount(2);
});
