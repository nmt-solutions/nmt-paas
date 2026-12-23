import { expect, type Locator } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({ trace: "off", screenshot: "off", video: "off" });

test.beforeAll(async ({ consoleApp: { db } }) => {
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 72000)`,
  );
});

async function enterSecret(dialog: Locator) {
  const input = dialog.getByLabel("Secret value");
  await expect(input).toHaveAttribute("type", "password");
  // Keep even disposable values out of Playwright's action log.
  return input.evaluate((field: HTMLInputElement) => {
    field.value = crypto.randomUUID();
    return field.value;
  });
}

async function expectEmptySecret(dialog: Locator) {
  // On failure, report only a boolean and never the previous value.
  const empty = await dialog
    .getByLabel("Secret value")
    .evaluate((field: HTMLInputElement) => field.value === "");
  expect(empty).toBe(true);
}

async function pasteSecret(dialog: Locator, oversized = false) {
  // Keep synthetic values local to the test, without touching the OS clipboard.
  return dialog
    .getByLabel("Secret value")
    .evaluate((field: HTMLInputElement, tooLong) => {
      const value = tooLong
        ? "x".repeat(16_385)
        : [crypto.randomUUID(), crypto.randomUUID(), ""].join("\n");
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      const paste = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      });
      // Synthetic events lack the native paste default. Let the browser apply
      // the password input's own value sanitization if paste was not handled.
      if (field.dispatchEvent(paste)) field.value = value;
      return value;
    }, oversized);
}

test("an owner saves a production secret and sees only its metadata after reload", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  host.identity.id = "user_scoped";
  try {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Orchard");
    await page.getByRole("checkbox", { name: "Backend" }).check();
    await page.getByRole("button", { name: "Create project" }).click();
    const open = page.getByRole("button", { name: "Secrets for Backend" });
    await open.click({ timeout: 15_000 });
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Production");
    await expect(dialog.getByLabel("Secret name")).toBeVisible({
      timeout: 15_000,
    });
    await dialog.getByLabel("Secret name").fill("ORCHARD_TOKEN");
    const value = await enterSecret(dialog);
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/secrets") && r.request().method() === "POST",
      { timeout: 15_000 },
    );
    await dialog.getByRole("button", { name: "Save secret" }).click();
    const response = await saved;
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.status()).toBe(204);
    await expect(dialog).toContainText("Version 1");
    await page.reload();
    const loaded = page.waitForResponse((r) => r.url().endsWith("/secrets"));
    await open.click();
    expect((await (await loaded).text()).includes(value)).toBe(false);
    await expect(dialog).toContainText("ORCHARD_TOKEN");
    await expect(dialog).toContainText("Version 1");
    expect((await page.content()).includes(value)).toBe(false);
    await expectEmptySecret(dialog);

    await page.setViewportSize({ width: 375, height: 812 });
    const edit = dialog.getByRole("button", { name: "Update ORCHARD_TOKEN" });
    await expect(edit).toBeVisible();
    await edit.click();
    await pasteSecret(dialog, true);
    await expectEmptySecret(dialog);
    const validation = await dialog
      .getByLabel("Secret value")
      .evaluate((field: HTMLInputElement) => field.validationMessage);
    expect(validation).toContain("16,384");
    await pasteSecret(dialog);
    await dialog.getByRole("button", { name: "Clear", exact: true }).click();
    await expectEmptySecret(dialog);
    await pasteSecret(dialog);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expectEmptySecret(dialog);
    await edit.click();
    const replacement = await pasteSecret(dialog);
    await expect(dialog.getByText("Multiline value pasted")).toBeVisible();
    const markup = await page.content();
    expect(
      replacement
        .trim()
        .split("\n")
        .some((line) => markup.includes(line)),
    ).toBe(false);
    const intact = page
      .waitForRequest(
        (request) =>
          request.url().endsWith("/secrets") && request.method() === "POST",
      )
      .then((request) => request.postDataJSON().value === replacement);
    await dialog.getByRole("button", { name: "Save new version" }).click();
    expect(await intact).toBe(true);
    await expect(dialog).toContainText("Version 2");
    await expectEmptySecret(dialog);
    await page.reload();
    await open.click();
    await expect(dialog).toContainText("Version 2");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    expect((await page.content()).includes(replacement)).toBe(false);
    const check = dialog.getByRole("button", { name: "Check ORCHARD_TOKEN" });
    await check.click({ timeout: 5000 });
    await expect(dialog.getByRole("status")).toContainText(
      "Version 2 verified",
    );
    await expect(check).toBeEnabled();

    // A prior version copied into the current record must not pass the check.
    await db.exec(`
      UPDATE "ServiceSecretVersions" current SET ciphertext = old.ciphertext
      FROM "ServiceSecretVersions" old, "ServiceSecrets" s
      WHERE current."secretId" = old."secretId" AND s.id = old."secretId"
        AND s."ownerId" = 'user_scoped' AND current.version = 2 AND old.version = 1
    `);
    await check.click({ timeout: 5000 });
    await expect(dialog.getByRole("alert")).toContainText("Could not verify");
    await expect(dialog.getByRole("status")).toHaveCount(0);
    await expect(check).toBeEnabled();
    await db.exec(
      `UPDATE "Projects" SET "userId" = 'user_other' WHERE "userId" = 'user_scoped'`,
    );
    await check.click({ timeout: 5000 });
    await expect(dialog.getByRole("alert")).toContainText(
      "Secrets are unavailable",
    );
    await expect(dialog.getByText("ORCHARD_TOKEN")).toHaveCount(0);
  } finally {
    await db.exec(
      `UPDATE "Projects" SET "userId" = 'user_scoped' WHERE "createdBy" = 'user_scoped'`,
    );
    host.identity.id = "user_owner";
  }
});

test("the secrets endpoint denies value reads, foreign IDs and client credentials without reflecting input", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_secret_policy";
  try {
    const {
      rows: [project],
    } = await db.query<{ id: number }>(`
      INSERT INTO "Projects" (name, "userId", "createdBy")
      VALUES ('Policy', 'user_secret_policy', 'user_secret_policy') RETURNING id
    `);
    const { rows } = await db.query<{ id: string }>(
      `
      INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
      VALUES ($1, 'backend', 'Store', 'user_secret_policy'), ($1, 'job', 'Mail', 'user_secret_policy')
      RETURNING id
    `,
      [project!.id],
    );
    const endpoints = rows.map(
      (service) =>
        `${origin}/api/projects/${project!.id}/services/${service.id}/secrets`,
    );
    expect((await page.request.get(endpoints[0]!)).status()).toBe(401);
    await openConsole(page, origin);
    const results = await page.evaluate(async (urls) => {
      const [first, sibling] = urls;
      const { environmentId } = await (await fetch(first!)).json();
      const value = crypto.randomUUID();
      const send = async (body: object, url = first!, bearer = false) => {
        const headers = new Headers({ "Content-Type": "application/json" });
        if (bearer)
          headers.set("Authorization", "Bearer " + crypto.randomUUID());
        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ environmentId, ...body }),
        });
        if ((await response.text()).length)
          throw new Error("Expected an empty reply");
        return response.status;
      };
      const create = { action: "create", name: "STORE", value };
      const created = await send(create);
      const { items } = await (await fetch(first!)).json();
      const { id, version } = items[0];
      const check = { action: "verify", id, version };
      return {
        created,
        metadata: Object.keys(items[0]).sort(),
        reveal: await send({ ...check, action: "read" }),
        override: await send({ ...check, consumer: "build", value }),
        client: await send(check, first!, true),
        foreign: await send(check, sibling!),
        write: await send({ ...check, action: "update", value }, sibling!),
        duplicate: await send(create),
        malformed: await send({
          ...create,
          name: "BAD",
          value: value + "\ud800",
        }),
      };
    }, endpoints);
    expect(results).toEqual({
      created: 204,
      metadata: ["id", "name", "version"],
      reveal: 400,
      override: 400,
      client: 401,
      foreign: 404,
      write: 404,
      duplicate: 409,
      malformed: 400,
    });
  } finally {
    host.identity.id = "user_owner";
  }
});
