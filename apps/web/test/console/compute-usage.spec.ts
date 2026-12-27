import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "usage",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("Account reconciles an idle app, two builds, a failed task and its hook across projects", async ({
  page,
  consoleApp: { db, host, origin, tasks },
}) => {
  test.setTimeout(210000);
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (502,'Reports','job','user_capacity');`);
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=45000000000
    WHERE "ownerId"='user_capacity'`);

  // Signed synthetic guest times. The final millisecond must survive display rounding.
  host.workload.elapsed = (scope) => {
    switch (scope.workload) {
      case "build":
        return 3600;
      case "frontend":
        return scope.action === "stop" ? 21600 : 10800;
      case "task-attempt":
        return 7200;
      case "customer-hook-attempt":
        return 14401;
      default:
        throw new Error("Unexpected guest");
    }
  };
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  async function configure(name: string) {
    await button("Source for " + name).click();
    await dialog.getByLabel("GitHub repository").selectOption("4567");
    await button("Save source").click();
    await expect(dialog).toBeHidden();
    await button("Release " + name).click();
  }

  await page.goto(origin + "/projects");
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await configure("Store");
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 30000,
  });
  await button("Close dialog").click();
  await refresh();
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const report = task({
        id: "report",
        run() { throw new Error("Synthetic failure"); },
        onFailure: {run() {}}
      });`,
  };
  await configure("Reports");
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 30000,
  });
  await button("Run report").click();
  await button("Submit run").click();
  await tasks!.resume();
  await expect(dialog).toContainText("Failure hook · Succeeded", {
    timeout: 65000,
  });
  await button("Close dialog").click();
  expect(host.workload.vms.size).toBe(1);
  // A heartbeat has confirmed half of the idle app's lifetime. Its next
  // ten seconds and the rest of the lease are still unspent.
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          origin + "/api/trpc/account.plan",
        );
        return (await response.json()).result.data.json.usage.usedMilliCuMs;
      },
      { timeout: 20000 },
    )
    .toBe(45_023_400_500);
  await button("Release Store").click();
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  await button("Close dialog").click();
  expect(host.workload.vms.size).toBe(0);
  await page.getByRole("link", { name: "Account", exact: true }).click();

  async function breakdown() {
    await expect(page.getByText("12.508 of 200 CU-hours used")).toBeVisible();
    const usage = page.getByRole("region", { name: "Usage by project" });
    await expect(usage).toContainText("Earlier usage");
    await expect(usage).toContainText("12.5 CU-hours");
    const shop = usage.locator("details").filter({ hasText: "Shop" });
    const support = usage.locator("details").filter({ hasText: "Support" });
    await expect(shop.locator("summary")).toContainText("0.004 CU-hours");
    await expect(support.locator("summary")).toContainText("0.004 CU-hours");
    await shop.locator("summary").click();
    await support.locator("summary").click();
    await usage.getByRole("checkbox", { name: "Exact units" }).check();
    await expect(shop.locator("summary")).toContainText("14,400,000");
    await expect(support.locator("summary")).toContainText("14,400,500");
    const store = shop.locator("dl > div");
    const reports = support.locator("dl > div");
    await expect(store.filter({ hasText: "Store · Build" })).toContainText(
      "3,600,000",
    );
    await expect(store.filter({ hasText: "Store · Frontend" })).toContainText(
      "10,800,000",
    );
    await expect(reports.filter({ hasText: "Reports · Build" })).toContainText(
      "3,600,000",
    );
    await expect(reports.filter({ hasText: "Reports · Task" })).toContainText(
      "3,600,000",
    );
    await expect(reports.filter({ hasText: "Reports · Hook" })).toContainText(
      "7,200,500",
    );
    await expect(usage).toContainText("45,028,800,500");
  }
  await breakdown();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await breakdown();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  const grant =
    await db.query(`SELECT "usedMilliCuMs"::text AS used FROM "MonthlyComputeGrants"
    WHERE "ownerId"='user_capacity'`);
  expect(grant.rows).toEqual([{ used: "45028800500" }]);
});
