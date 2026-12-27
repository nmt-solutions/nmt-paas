import { expect, type Locator } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({
  integrations: "secrets",
  trace: "off",
  screenshot: "off",
  video: "off",
});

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

async function expectPasteRejected(input: Locator, value: string) {
  const rejected = await input.evaluate((field: HTMLInputElement, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    const paste = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    });
    field.dispatchEvent(paste);
    return paste.defaultPrevented && field.validity.customError;
  }, value);
  expect(rejected).toBe(true);
}

test("only a frontend offers public configuration and keeps edits after reload", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_public_config";
  try {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Library");
    await page.getByRole("checkbox", { name: "Frontend" }).check();
    await page.getByRole("checkbox", { name: "Backend" }).check();
    await page.getByRole("button", { name: "Create project" }).click();
    const open = page.getByRole("button", { name: "Secrets for Frontend" });
    const dialog = page.getByRole("dialog");
    const config = dialog.getByRole("button", { name: "Public configuration" });
    await open.click({ timeout: 15_000 });
    await expect(config).toBeVisible({ timeout: 15_000 });
    await expectPasteRejected(
      dialog.getByLabel("Secret name"),
      "A".repeat(129),
    );
    await enterSecret(dialog);
    await config.click();
    await expect(dialog).toContainText("visible to visitors");
    const publicValue = dialog.getByLabel("Public value");
    expect(
      await publicValue.evaluate(
        (field: HTMLInputElement) => field.value === "",
      ),
    ).toBe(true);
    await expectPasteRejected(
      dialog.getByLabel("Public name"),
      "BOOKS\n_REGION",
    );
    await dialog.getByLabel("Public name").fill("BOOKS_REGION");
    await expectPasteRejected(publicValue, "Mumbai\r\nDelhi");
    await expectPasteRejected(publicValue, "a".repeat(16_385));
    await publicValue.fill("Mumbai");
    const save = dialog.getByRole("button", { name: "Save public value" });
    await save.click();
    await expect(dialog.getByText("Mumbai")).toBeVisible();
    await dialog.getByRole("button", { name: "Edit BOOKS_REGION" }).click();
    await dialog.getByLabel("Public value").fill("Delhi");
    await save.click();
    await expect(dialog.getByText("Delhi")).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await open.click();
    await config.click();
    await expect(dialog.getByText("Delhi")).toBeVisible();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Secrets for Backend" }).click();
    await expect(dialog.getByLabel("Secret name")).toBeVisible();
    await expect(config).toHaveCount(0);
    await expect(dialog).not.toContainText("BOOKS_REGION");
  } finally {
    host.identity.id = "user_owner";
  }
});

test("an owner chooses a private consumer and cannot use the binding on a sibling", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_bindings";
  try {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Studio");
    for (const name of ["Frontend", "Backend", "Job service"]) {
      await page.getByRole("checkbox", { name }).check();
    }
    await page.getByRole("button", { name: "Create project" }).click();

    const open = (name: string) =>
      page
        .getByRole("button", { name: "Secrets for " + name })
        .click({ timeout: 15_000 });
    const dialog = page.getByRole("dialog");
    await open("Frontend");
    const access = dialog.getByLabel("Used by");
    await expect(access).toHaveValue("none");
    await expect(dialog).toContainText("NMT credentials");
    await dialog.getByLabel("Secret name").fill("NMT_CANARY");
    await access.selectOption("build");
    const value = await enterSecret(dialog);
    await dialog.getByRole("button", { name: "Save secret" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "This name is reserved for builds. Choose another name.",
    );
    await dialog.getByLabel("Secret name").fill("NEXT_PUBLIC_PRIVATE");
    await dialog.getByRole("button", { name: "Save secret" }).click();
    await expect(
      dialog.getByText("Build only", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    await page.reload();
    await open("Frontend");
    await expect(dialog.getByText("NEXT_PUBLIC_PRIVATE")).toBeVisible();
    await dialog
      .getByRole("button", { name: "Check NEXT_PUBLIC_PRIVATE" })
      .click();
    await expect(dialog.getByRole("status")).toHaveText("Version 1 verified");
    await dialog.getByRole("button", { name: "Public configuration" }).click();
    await expect(dialog).not.toContainText("NEXT_PUBLIC_PRIVATE");
    expect((await page.content()).includes(value)).toBe(false);
    await page.keyboard.press("Escape");
    const sibling = page.waitForResponse((response) =>
      response.url().endsWith("/secrets"),
    );
    await open("Backend");
    const siblingUrl = (await sibling).url();
    await expect(dialog.getByText("No secrets yet")).toBeVisible();
    await expect(access.locator("option")).toHaveText([
      "No access",
      "Build only",
      "Server runtime",
    ]);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 375, height: 812 });
    await open("Job service");
    await expect(access.locator("option")).toHaveText([
      "No access",
      "Build only",
      "Job tasks",
    ]);
    await dialog.getByLabel("Secret name").fill("MAIL");
    await access.selectOption("job");
    await pasteSecret(dialog);
    await dialog.getByRole("button", { name: "Save secret" }).click();
    const changeAccess = async () => {
      await dialog
        .getByRole("button", { name: "More actions for MAIL" })
        .click({ timeout: 5000 });
      await page.getByRole("menuitem", { name: "Access" }).click();
    };
    await changeAccess();
    await expect(access).toHaveValue("job");
    await access.selectOption("build");
    await dialog.getByRole("button", { name: "Save access" }).click();
    await expect(dialog).toContainText("Version 2");
    await page.reload();
    await open("Job service");
    await expect(
      dialog.getByText("Build only", { exact: true }).filter({ visible: true }),
    ).toBeVisible();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);

    // Redirect just the target of a real form submission to a sibling.
    // Both services allow builds and share the same production environment.
    await changeAccess();
    await access.selectOption("none");
    await page.route("**/secrets", async (route) => {
      if (route.request().method() === "POST") {
        return route.continue({ url: siblingUrl });
      }
      await route.continue();
    });
    await dialog.getByRole("button", { name: "Save access" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Could not save");
    await page.reload();
    await open("Job service");
    await changeAccess();
    await expect(access).toHaveValue("build");
  } finally {
    host.identity.id = "user_owner";
  }
});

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
    const repair = dialog.getByRole("button", {
      name: "Recover ORCHARD_TOKEN",
    });
    await expect(repair).toBeEnabled();
    await db.exec(
      `UPDATE "Projects" SET "userId" = 'user_other' WHERE "userId" = 'user_scoped'`,
    );
    await repair.click();
    await dialog.getByRole("button", { name: "Recover version 2" }).click();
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

test("an owner rotates a key and only the new version can serve the saved consumer", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_rotation";
  try {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Archive");
    await page.getByRole("checkbox", { name: "Backend" }).check();
    await page.getByRole("button", { name: "Create project" }).click();
    const open = page.getByRole("button", { name: "Secrets for Backend" });
    await open.click({ timeout: 15_000 });
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Secret name").fill("ARCHIVE_TOKEN");
    await dialog.getByLabel("Used by").selectOption("runtime");
    const value = await enterSecret(dialog);
    await dialog.getByRole("button", { name: "Save secret" }).click();
    const check = dialog.getByRole("button", { name: "Check ARCHIVE_TOKEN" });
    await check.click();
    await expect(dialog.getByRole("status")).toHaveText("Version 1 verified");
    const more = dialog.getByRole("button", {
      name: "More actions for ARCHIVE_TOKEN",
    });
    await more.click({ timeout: 5000 });
    await page.getByRole("menuitem", { name: "Rotate key" }).click();
    await expect(dialog).toContainText("No running workloads");
    await dialog.getByRole("button", { name: "Confirm rotation" }).click();
    await expect(dialog).toContainText("Version 2 · Key 2");

    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await open.click();
    await expect(dialog).toContainText("Version 2 · Key 2");
    const row = dialog
      .getByRole("listitem")
      .filter({ hasText: "ARCHIVE_TOKEN" });
    await expect(row).toContainText("Server runtime");
    await more.click();
    await page.getByRole("menuitem", { name: "Revoke" }).click();
    await expect(dialog).toContainText("Revoke ARCHIVE_TOKEN version 2?");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(check).toBeVisible();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    expect((await page.content()).includes(value)).toBe(false);

    // A client may still have the previous version open.
    await page.route(
      "**/secrets",
      (route) => {
        const body = route.request().postDataJSON();
        return route.continue({
          postData: JSON.stringify({ ...body, version: 1 }),
        });
      },
      { times: 1 },
    );
    await check.click();
    await expect(dialog.getByRole("alert")).toContainText("Could not verify");
    await check.click();
    await expect(dialog.getByRole("status")).toHaveText("Version 2 verified");

    const restoreOldCopy = async () => {
      await db.exec(`
        UPDATE "ServiceSecrets" SET version = 1 WHERE "ownerId" = 'user_rotation';
        DELETE FROM "ServiceSecretVersions" WHERE version = 2 AND "secretId" IN
          (SELECT id FROM "ServiceSecrets" WHERE "ownerId" = 'user_rotation');
      `);
      await page.reload();
      await open.click();
      await expect(row).toContainText("Recovery required");
      await expect(check).toHaveCount(0);
    };
    await restoreOldCopy();
    await row.getByRole("button", { name: "Recover ARCHIVE_TOKEN" }).click();
    await expect(dialog).toContainText("Saved access will be Server runtime");
    await dialog.getByRole("button", { name: "Recover version 2" }).click();
    await expect(row).toContainText("Recovered");
    await page.reload();
    await open.click();
    await expect(row).toContainText("Version 2 · Key 2");
    await expect(row).toContainText("Recovered");
    await check.click();
    await expect(dialog.getByRole("status")).toHaveText("Version 2 verified");

    // A restored owner may need to revoke access before keys are recovered.
    await restoreOldCopy();
    await dialog
      .getByRole("button", { name: "Revoke ARCHIVE_TOKEN" })
      .click({ timeout: 5000 });
    await expect(dialog).toContainText("Revoke ARCHIVE_TOKEN version 2?");
    await expect(dialog).toContainText("Server runtime will lose access");
    await dialog.getByRole("button", { name: "Confirm revocation" }).click();
    await expect(dialog).toContainText("Revoked");
    await page.reload();
    await open.click();
    await expect(dialog).toContainText("Revoked");
    await expect(row).toContainText("No access");
    await expect(row).toContainText("Version 2");
    await expect(row).not.toContainText("Server runtime");
    await expect(
      row.getByRole("button", { name: "Recover ARCHIVE_TOKEN" }),
    ).toHaveCount(0);
    await expect(check).toHaveCount(0);
    await expect(more).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Update ARCHIVE_TOKEN" }),
    ).toHaveCount(0);
  } finally {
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
      const bind = { action: "bind", id, version, consumer: "runtime" };
      const bound = { action: "check", id, version: 2, consumer: "runtime" };
      const rotate = { action: "rotate", id, version: 2 };
      const revoke = { action: "revoke", id, version: 3 };
      const restore = { action: "recover", id, version: 3, backupVersion: 3 };
      return {
        created,
        metadata: Object.keys(items[0]).sort(),
        reveal: await send({ ...check, action: "read" }),
        override: await send({ ...check, consumer: "build", value }),
        client: await send(check, first!, true),
        foreign: await send(check, sibling!),
        write: await send({ ...check, action: "update", value }, sibling!),
        duplicate: await send(create),
        publicBackend: await send({
          ...create,
          action: "createPublic",
          value: "region",
        }),
        platform: await send({ ...bind, consumer: "nmt" }),
        wrongKind: await send({ ...bind, consumer: "job" }),
        unbound: await send({ ...bound, version }),
        bind: await send(bind),
        stale: await send(bind),
        oldVerifier: await send({ ...check, version: 2 }),
        wrongConsumer: await send({ ...bound, consumer: "build" }),
        foreignCheck: await send(bound, sibling!),
        wrongEnvironment: await send({
          ...bound,
          environmentId: crypto.randomUUID(),
        }),
        forgedOperation: await send({
          ...bound,
          operationId: crypto.randomUUID(),
        }),
        authorized: await send(bound),
        forgedKey: await send({ ...rotate, keyVersion: 7 }),
        foreignRotation: await send(rotate, sibling!),
        rotation: await send(rotate),
        repeatedRotation: await send(rotate),
        staleCheck: await send(bound),
        siblingRevoke: await send(revoke, sibling!),
        oldRevoke: await send({ ...revoke, version: 2 }),
        wrongEnvironmentRevoke: await send({
          ...revoke,
          environmentId: crypto.randomUUID(),
        }),
        siblingRestore: await send(restore, sibling!),
        unnecessaryRestore: await send(restore),
        revoked: await send(revoke),
        revokedCheck: await send({ ...bound, version: 3 }),
        revokedBind: await send({ ...bind, version: 3 }),
        revokedUpdate: await send({ ...revoke, action: "update", value }),
        revokedRecovery: await send(restore),
        forgedRemoval: await send({
          ...revoke,
          action: "removeArtifact",
          artifactId: crypto.randomUUID(),
        }),
        malformed: await send({
          ...create,
          name: "BAD",
          value: value + "\ud800",
        }),
      };
    }, endpoints);
    expect(results).toEqual({
      created: 204,
      metadata: [
        "backup",
        "consumer",
        "id",
        "keyVersion",
        "name",
        "recovery",
        "revokedAt",
        "version",
      ],
      reveal: 400,
      override: 400,
      client: 401,
      foreign: 404,
      write: 404,
      duplicate: 409,
      publicBackend: 400,
      platform: 400,
      wrongKind: 400,
      unbound: 404,
      bind: 204,
      stale: 409,
      oldVerifier: 404,
      wrongConsumer: 404,
      foreignCheck: 404,
      wrongEnvironment: 404,
      forgedOperation: 400,
      authorized: 204,
      forgedKey: 400,
      foreignRotation: 404,
      rotation: 204,
      repeatedRotation: 409,
      staleCheck: 409,
      siblingRevoke: 404,
      oldRevoke: 409,
      wrongEnvironmentRevoke: 404,
      siblingRestore: 404,
      unnecessaryRestore: 409,
      revoked: 204,
      revokedCheck: 409,
      revokedBind: 409,
      revokedUpdate: 409,
      revokedRecovery: 409,
      forgedRemoval: 400,
      malformed: 400,
    });
  } finally {
    host.identity.id = "user_owner";
  }
});
