import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "secrets",
  trace: "off",
  screenshot: "off",
  video: "off",
});
test.setTimeout(120_000);

test("admin filters private access after reload and another administrator cannot see it", async ({
  page,
  browser,
  consoleApp: { origin, host, db },
}) => {
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 79000)`,
  );
  host.identity.id = "user_audit";
  host.permissions.add("admin");
  const other = await browser.newPage();
  try {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Archive");
    await page.getByRole("checkbox", { name: "Backend" }).check();
    await page.getByRole("button", { name: "Create project" }).click();
    await page
      .getByRole("button", { name: "Secrets for Backend" })
      .click({ timeout: 15000 });
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Secret name").fill("PRIVATE_CANARY");
    await dialog.getByLabel("Used by").selectOption("runtime");
    const value = await dialog
      .getByLabel("Secret value")
      .evaluate((field: HTMLInputElement) => {
        field.value = crypto.randomUUID();
        return field.value;
      });
    await dialog.getByRole("button", { name: "Save secret" }).click();
    await dialog.getByRole("button", { name: "Check PRIVATE_CANARY" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Version 1 verified");
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(origin + "/admin");
    const history = page.getByRole("region", { name: "Audit history" });
    await expect(history).toContainText("Signed in");
    const category = history.getByLabel("Event type");
    await category.selectOption("secret");
    await history.getByLabel("Time period").selectOption("7");
    await expect(history).toContainText("Secret checked");
    await page.reload();
    await expect(category).toHaveValue("secret");
    await expect(history.getByLabel("Time period")).toHaveValue("7");
    await expect(history).toContainText("Secret created");
    await expect(history).not.toContainText("Signed in");
    const output = await history.textContent();
    expect(output?.includes(value) || output?.includes("PRIVATE_CANARY")).toBe(
      false,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);

    host.identity.id = "user_other_admin";
    await openConsole(other, origin);
    await other.goto(page.url());
    await expect(
      other.getByRole("region", { name: "Audit history" }),
    ).toContainText("No matching events");
    await page.reload();
    await expect(history).toContainText("Secret checked");

    // Delay only the health summary. The node and recovery checks stay live.
    const health = page.getByRole("region", { name: "Operational health" });
    await expect(health).toContainText("No current incidents");
    let resume!: () => void;
    const stalled = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route(
      "**/api/trpc/admin.health?*",
      async (route) => {
        await stalled;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await expect(health).toContainText("Some checks are unavailable", {
        timeout: 20_000,
      });
      await expect(health).not.toContainText("No current incidents");
      const retry = health.getByRole("button", { name: "Check again" });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(health).toContainText("No current incidents");
    } finally {
      resume();
    }
    await expect(health).toContainText("No current incidents");
  } finally {
    host.identity.id = "user_owner";
    host.permissions.clear();
    await other.close();
  }
});
