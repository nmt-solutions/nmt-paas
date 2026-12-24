import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "images",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150_000);

test("the operator removes only a build-only image and reconciles a lost reply after restart", async ({
  page,
  browser,
  consoleApp: { db, host, origin, registry, restart },
}) => {
  await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Store").click();
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 35000,
  });
  const running = host.releases.digest;
  expect(await registry!.status(running)).toBe(200);
  expect(
    await registry!.status(running, "DELETE", registry!.manager.publisher),
  ).toBe(403);
  expect(await registry!.status(running, "DELETE")).toBe(403);
  expect(await (await page.request.get(host.releases.url)).text()).toBe(
    "Store at aaaaaaaa",
  );
  expect(
    (await page.request.get(origin + "/api/trpc/admin.imageCleanup")).status(),
  ).toBe(403);
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("Use default branch").uncheck();
  await dialog.getByLabel("Deployed branch").fill("release/api");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Store").click();
  await dialog
    .getByRole("checkbox", { name: "I reviewed this change" })
    .check();
  await button("Build only").click();
  await expect(dialog.getByRole("status")).toContainText("Image ready", {
    timeout: 35000,
  });
  const unused = host.releases.digest;
  expect(unused).not.toBe(running);
  expect(await registry!.status(unused)).toBe(200);
  await page.goto("about:blank");
  const checkOwnerStatus = async (url: string, message: string) => {
    await page.goto(url + "/projects");
    await button("Release Store").click();
    await expect(dialog.getByRole("status")).toHaveText(message);
    await page.goto("about:blank");
  };

  host.identity.id = "user_operator";
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  operator.setDefaultTimeout(15000);
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const panel = operator.getByRole("region", { name: "Image cleanup" });
    await expect(panel).toContainText("In use", { timeout: 10000 });
    await expect(panel).toContainText(running);
    const entry = (digest: string) =>
      panel.getByRole("article").filter({ hasText: digest });
    await expect(entry(running).getByRole("button")).toHaveCount(0);
    await expect(entry(unused)).toContainText("Unreferenced");
    const remove = entry(unused).getByRole("button", { name: "Remove image" });
    await expect(remove).toBeVisible({ timeout: 5000 });
    registry!.faults.hideDeleted = true;
    registry!.faults.loseReply = true;
    await remove.click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(entry(unused)).toContainText("Removal unconfirmed", {
      timeout: 15000,
    });
    expect(await registry!.status(unused)).toBe(404);
    expect(await registry!.status(running)).toBe(200);
    expect(await (await operator.request.get(host.releases.url)).text()).toBe(
      "Store at aaaaaaaa",
    );
    await checkOwnerStatus(origin, "Image unavailable · Service unchanged");
    await operator.goto("about:blank");
    const newOrigin = await restart();
    await operator.goto(newOrigin + "/admin");
    await expect(entry(unused)).toContainText("Removal unconfirmed");
    registry!.faults.hideDeleted = false;
    await entry(unused).getByRole("button", { name: "Check removal" }).click();
    const code = operator.getByLabel("Authenticator code");
    await expect(code.or(entry(unused).getByText("Removed"))).toBeVisible();
    if (await code.isVisible()) {
      await code.fill("235711");
      await operator
        .getByRole("button", { name: "Verify", exact: true })
        .click();
    }
    await expect(entry(unused)).toContainText("Removed");
    await operator.reload();
    await expect(entry(unused)).toContainText("Removed");
    await expect(entry(unused).getByRole("button")).toHaveCount(0);
    expect(await registry!.status(running)).toBe(200);
    await checkOwnerStatus(newOrigin, "Image removed · Service unchanged");
    await expect
      .poll(() => operator.evaluate(() => document.documentElement.scrollWidth))
      .toBe(375);
  } finally {
    await operator.close();
  }
});
