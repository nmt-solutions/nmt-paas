import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({ integrations: "import" });
test.setTimeout(120_000);

test("creating a second project and signing back in preserve the owner's monthly grant and usage", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await openConsole(page, origin);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs" = 135000000000
    WHERE "ownerId" = 'user_owner';
    INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
    VALUES ('user_owner', 'user_owner', 456, 'completed');
    SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 2);
    SELECT setval(pg_get_serial_sequence('"Apps"', 'id'), 2);
    SELECT setval(pg_get_serial_sequence('"Deployments"', 'id'), 21);
  `);
  const grant = async () => {
    const result = await db.query(`
      SELECT "monthStart"::text, "grantedAt"::text, "usedMilliCuMs"::text, "includedMilliCuMs"::text
      FROM "MonthlyComputeGrants" WHERE "ownerId" = 'user_owner'
    `);
    return result.rows;
  };
  const before = await grant();
  expect(before).toHaveLength(1);
  const account = page.getByRole("link", { name: "Account", exact: true });
  const usage = page.getByText("37.5 of 200 CU-hours used");
  await account.click();
  await expect(usage).toBeVisible({ timeout: 15_000 });
  const reset = await page.locator("time").innerText();

  await page.getByRole("link", { name: "New project" }).first().click();
  await page.getByRole("tab", { name: "Import from GitHub" }).click();
  await page
    .getByRole("link", { name: "Import", exact: true })
    .click({ timeout: 20_000 });
  await page
    .getByPlaceholder("my-project")
    .fill("Second project", { timeout: 15_000 });
  const presetIcon = page
    .getByRole("button", { name: "Framework Vite", exact: true })
    .locator("img");
  await expect
    .poll(() =>
      presetIcon.evaluate((icon: HTMLImageElement) => icon.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.screenshot({
    path: test.info().outputPath("import.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Deploy", exact: true }).click();
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible({
    timeout: 20_000,
  });
  await page.goto(`${origin}/projects`);
  await expect(page.getByRole("heading", { name: "Studio" })).toBeVisible();
  const imported = page.getByRole("region", { name: "Second project" });
  await expect(imported.getByText("Production", { exact: true })).toHaveCount(
    1,
  );
  await expect(imported.getByText(/preview|staging/i)).toHaveCount(0);
  expect(await grant()).toEqual(before);

  await account.click();
  await expect(usage).toBeVisible();
  await page.reload();
  await expect(usage).toBeVisible();
  await expect(page.locator("time")).toHaveText(reset);
  await page.context().clearCookies();
  await openConsole(page, origin);
  await account.click();
  await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible();
  await expect(usage).toBeVisible();
  await expect(page.locator("time")).toHaveText(reset);
  expect(await grant()).toEqual(before);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(usage).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("account-usage.png") });
});
