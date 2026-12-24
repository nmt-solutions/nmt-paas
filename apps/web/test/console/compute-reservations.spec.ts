import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "reservations",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("two projects race for shared allowance and recover a lost start and stop", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180_000);
  const refresh = await seed(db, host, 8000);
  await openConsole(page, origin);
  // Both fit the node. The 600-second Free build needs the entire balance.
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=719400000000
    WHERE "ownerId"='user_capacity';
  `);
  host.workload.elapsed = (scope) => {
    if (scope.workload === "build") return 3600;
    return scope.action === "stop" ? 21600 : 10800;
  };
  host.releases.holdBuild = true;
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  await page.goto(origin + "/projects");
  for (const name of ["Help", "Store"]) {
    await button("Hardware for " + name).click();
    await button("Save hardware").click();
    await expect(dialog).toBeHidden();
  }
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await button("Release Store").click();

  const help = await page.context().newPage();
  const hardware = help.getByRole("button", { name: "Hardware for Help" });
  const request = help.getByRole("button", { name: "Request start" });
  const release = help.getByRole("button", { name: "Release reservation" });
  const state = help.getByRole("dialog").getByRole("status");
  await help.goto(origin + "/projects");
  await hardware.click();
  await Promise.all([button("Build and run").click(), request.click()]);
  await expect(state).toContainText(
    /Hardware reserved|Waiting for compute allowance/,
  );
  if (await release.isVisible()) {
    await expect(status).toHaveText("Waiting for compute allowance");
    expect(host.workload.vms.size).toBe(0);
    await release.click();
    await expect(status).toHaveText("Building", { timeout: 20000 });
    await request.click();
  }
  await expect(status).toHaveText("Building", { timeout: 20000 });
  await help.reload();
  await hardware.click();
  await expect(state).toContainText("Waiting for compute allowance");
  await expect(help.getByText(/Wait ends/)).toBeVisible();
  expect(host.workload.vms.size).toBe(1);

  const account = await page.context().newPage();
  await account.setViewportSize({ width: 375, height: 812 });
  await account.goto(origin + "/account");
  async function balance(available: string, reserved: string, used: string) {
    await account.reload();
    await account.getByRole("checkbox", { name: "Exact units" }).check();
    const plan = account.getByRole("region", { name: "Free plan" });
    await expect(plan).toContainText("Available" + available);
    await expect(plan).toContainText("Reserved" + reserved);
    await expect(plan).toContainText("Total used" + used);
    expect(
      await account.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  }
  // The start receipt reports zero. Wait for the first signed heartbeat.
  await expect(account.getByText("199.834 of 200 CU-hours used")).toBeVisible({
    timeout: 30000,
  });
  await balance("0", "596,400,000", "719,403,600,000");
  await expect(account.getByText(/Usage quota exhausted/)).toHaveCount(0);
  await refresh();
  host.releases.beforeReady = async () => {
    host.workload.failure = "lost-start";
  };
  host.releases.holdBuild = false;
  await expect(status).toHaveText("Recovery required", { timeout: 30000 });
  await expect(state).toContainText("Hardware reserved", { timeout: 15000 });
  expect(host.workload.vms.size).toBe(1);
  // 180 seconds of app authority plus a 120-second diagnostic at 0.5 CU.
  await balance("446,400,000", "150,000,000", "719,403,600,000");
  await button("Check service").click();
  await expect(status).toHaveText("Running");
  host.workload.failure = "lost-stop";
  await button("Stop service").click();
  await expect(status).toHaveText("Recovery required");
  expect(host.workload.vms.size).toBe(0);
  await balance("446,400,000", "144,600,000", "719,409,000,000");
  await page.reload();
  await button("Release Store").click();
  await button("Check service").click();
  await expect(status).toHaveText("Service stopped");
  await balance("525,600,000", "60,000,000", "719,414,400,000");
  await release.click();
  await expect(state).toContainText("Reservation released");
  await balance("585,600,000", "0", "719,414,400,000");
});

test("an exhausted owner can sign back in and review usage, billing and the next reset", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(120_000);
  host.identity.id = "user_suspended";
  await openConsole(page, origin);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_suspended'`);
  await page.context().clearCookies();
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await expect(page.getByText("200 of 200 CU-hours used")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
  await expect(page.getByText(/^Resets .*00:00 UTC$/)).toBeVisible();
  await page.getByText("Billing", { exact: true }).click();
  await expect(page.getByText(/Starter.*2,000 CU-hours/)).toBeVisible();
  await expect(page.getByText(/Upgrades are unavailable/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});
