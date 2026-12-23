import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({ integrations: "import" });
test.setTimeout(120_000);

test("an owner can recover the same deployment after a lost reply and inspect an earlier operation", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  host.identity.id = "user_operations";
  host.queue.mode = "offline";
  try {
    await db.exec(`
      INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
      VALUES ('user_operations', 'user_operations', 456, 'completed');
      SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 60000);
      SELECT setval(pg_get_serial_sequence('"Apps"', 'id'), 60000);
      SELECT setval(pg_get_serial_sequence('"Deployments"', 'id'), 60000);
    `);
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByRole("tab", { name: "Import from GitHub" }).click();
    await page
      .getByRole("link", { name: "Import", exact: true })
      .click({ timeout: 20_000 });
    await page
      .getByPlaceholder("my-project")
      .fill("Orders", { timeout: 15_000 });
    await page.getByRole("button", { name: "Deploy", exact: true }).click();
    const operation = page.getByRole("region", {
      name: "Deployment operation",
    });
    await expect(operation).toContainText("Queue confirmation pending", {
      timeout: 20_000,
    });
    const first = page.url();
    const identity = operation.getByText(/^Operation [a-f0-9-]{36}$/);
    const saved = await identity.innerText();
    await expect(operation).toContainText("Generation 1");
    await page.reload();
    await expect(identity).toHaveText(saved);
    await expect(operation).toContainText("Automatic recovery");
    host.queue.mode = "available";
    await expect(operation).toContainText("Queue confirmed", {
      timeout: 20_000,
    });
    await expect(operation).toContainText("Waiting for execution");
    const firstId = Number(new URL(first).searchParams.get("deployment"));
    expect(host.queue.deployments.has(firstId)).toBe(true);
    await page.screenshot({ path: test.info().outputPath("operation.png") });

    // Simulate worker observations at the persistence boundary. This host
    // only accepts handoffs, it never runs customer code.
    await db.query(
      "UPDATE \"Deployments\" SET status = 'failed' WHERE id = $1",
      [firstId],
    );
    await page.reload();
    await expect(identity).toHaveText(saved);
    await expect(operation).toContainText("Execution failed");
    await expect(operation).not.toContainText("Waiting for execution");

    // The server commits and replies. Only the browser loses the response.
    await page.route(
      "**/api/trpc/app.redeploy**",
      async (route) => {
        const result = await route.fetch();
        expect(result.ok()).toBe(true);
        await route.abort();
      },
      { times: 1 },
    );
    const redeploy = page.getByRole("button", {
      name: "Redeploy",
      exact: true,
    });
    await redeploy.click();
    await expect(page.getByText("Could not confirm submission")).toBeVisible();
    await page.reload();
    await redeploy.click();
    await expect(operation).toContainText("Generation 2");
    const second = await identity.innerText();
    expect(second).not.toBe(saved);
    await page.reload();
    await expect(identity).toHaveText(second);
    await expect(page.getByRole("tab", { name: /Deployments/ })).toContainText(
      "2",
    );
    await expect(operation).not.toContainText(/ready|container started/i);
    const secondId = Number(new URL(page.url()).searchParams.get("deployment"));
    expect(host.queue.deployments.has(secondId)).toBe(true);
    await db.query(
      "UPDATE \"Deployments\" SET status = 'success' WHERE id = $1",
      [secondId],
    );
    await page.reload();
    await expect(identity).toHaveText(second);
    await expect(operation).toContainText("Container started");
    await expect(operation).toContainText("Recovery pending");
    await expect(operation).toContainText(
      "Application readiness has not been checked",
    );
    await db.query(
      'UPDATE "Deployments" SET "executionComplete" = true WHERE id = $1',
      [secondId],
    );
    await expect(operation).not.toContainText("Recovery pending", {
      timeout: 10_000,
    });

    host.queue.mode = "refused";
    await page.setViewportSize({ width: 375, height: 812 });
    await redeploy.click();
    await expect(operation).toContainText("Dispatch rejected by the host");
    await page.reload();
    await expect(operation).toContainText("Generation 3");
    await expect(operation).toContainText("Dispatch rejected by the host");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await page.screenshot({
      path: test.info().outputPath("operation-phone.png"),
    });
    await page.goto(first);
    await expect(identity).toHaveText(saved);
    await expect(operation).toContainText("Superseded");
    await expect(operation).toContainText("Execution failed");
    await expect(operation).not.toContainText(
      /Automatic recovery|Dispatch rejected/,
    );
    await page.getByRole("link", { name: /View latest #/ }).click();
    await expect(operation).toContainText("Generation 3");
    await expect(operation).toContainText("Dispatch rejected by the host");
  } finally {
    host.identity.id = "user_owner";
    host.queue.mode = "available";
    await db.exec(
      `DELETE FROM "GithubAppInstallations" WHERE "userId" = 'user_operations'`,
    );
  }
});
