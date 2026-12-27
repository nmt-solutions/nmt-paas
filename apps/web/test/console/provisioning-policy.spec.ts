import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "provisioning",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test.beforeEach(({ consoleApp: { host } }) => {
  host.permissions.clear();
  host.identity.id = "user_owner";
});

test("an operator without approved pools cannot enable provisioning", async ({
  page,
  consoleApp: { host, origin },
}) => {
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Admin" }).click();
  const policy = page.getByRole("region", { name: "Machine provisioning" });
  await expect(policy).toContainText("Off · No approved pools.");
  await expect(policy.getByRole("button")).toHaveCount(0);
});

test("a verified operator sets node and spend limits on a reviewed pool", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  const foreign = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProvisioningPools" (id,"operatorId",name,"costPaise")
    VALUES (gen_random_uuid(),'user_policy','West',1250), ($1,'someone-else','East',0)`,
    [foreign],
  );
  host.permissions.add("admin");
  host.identity.id = "user_policy";
  await page.setViewportSize({ width: 375, height: 812 });
  await openConsole(page, origin);
  await page.goto(origin + "/admin");
  const policy = page.getByRole("region", { name: "Machine provisioning" });
  const pool = policy.getByRole("group", { name: "West" });
  await expect(pool).toContainText("Off · 4 nodes · ₹0 budget");
  await expect(policy).not.toContainText("East");
  await pool.getByLabel("Enable provisioning").check();
  await pool.getByLabel("Node limit").fill("2");
  await pool.getByLabel("Budget (₹)").fill("25.01");
  await pool.getByLabel("Approve ₹12.50 per machine").check();
  await pool.getByRole("button", { name: "Save policy" }).click();
  await page.getByLabel("Authenticator code").fill("235711");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(pool).toContainText("On · 2 nodes · ₹25.01 budget");
  await page.reload();
  await expect(pool.getByLabel("Node limit")).toHaveValue("2");
  await expect(pool.getByLabel("Approve ₹12.50 per machine")).toBeChecked();
  await expect(pool.getByLabel("Budget (₹)")).toHaveValue("25.01");
  const forged = await page.request.post(origin + "/api/trpc/admin.savePool", {
    headers: { Origin: origin },
    data: {
      json: {
        id: foreign,
        revision: 0,
        enabled: true,
        maxNodes: 1,
        budgetPaise: 0,
        costApproved: false,
      },
    },
  });
  expect(forged.status()).toBe(412);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test("owner requests wait for approval and compete for four planned machines without reserving hardware", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await db.exec(`
    WITH pool AS (
      INSERT INTO "ProvisioningPools" ("operatorId",name,"costPaise")
      VALUES ('user_operator','North',1250) RETURNING id
    )
    INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
    SELECT pool.id,repeat(n::text,64),repeat('3',64),false FROM pool,generate_series(1,6) n;
    INSERT INTO "Projects" (id,name,"userId","createdBy")
    SELECT 500+n,'Store '||n,'user_planner','user_planner' FROM generate_series(1,5) n;
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    SELECT 500+n,'Shop '||n,'frontend','user_planner' FROM generate_series(1,5) n;
  `);
  host.identity.id = "user_planner";
  await openConsole(page, origin);
  const tabs = [page];
  for (let i = 1; i < 5; i++) tabs.push(await page.context().newPage());
  const starts = await Promise.all(
    tabs.map(async (tab, index) => {
      await tab.goto(origin + "/projects");
      const button = tab.getByRole("button", {
        name: "Hardware for Shop " + (index + 1),
      });
      const dialog = tab.getByRole("dialog");
      await button.click();
      await dialog.getByRole("button", { name: "Save hardware" }).click();
      await button.click();
      return {
        button,
        dialog,
        request: dialog.getByRole("button", { name: "Request start" }),
      };
    }),
  );
  const first = starts[0]!;
  await first.request.click();
  await expect(first.dialog.getByRole("status")).toContainText(
    "Waiting for capacity",
  );
  await expect(first.dialog).toContainText("No additional capacity planned");
  const deadline = await first.dialog.locator("time").getAttribute("datetime");
  host.identity.id = "user_operator";
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const pool = operator.getByRole("group", { name: "North" });
    const save = pool.getByRole("button", { name: "Save policy" });
    await pool.getByLabel("Enable provisioning").check();
    await pool.getByLabel("Budget (₹)").fill("75");
    await save.click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(pool).toContainText("Approve the machine cost");
    await expect(pool).toContainText("0 planned · ₹0 held");
    await pool.getByLabel("Budget (₹)").fill("0");
    await pool.getByLabel("Approve ₹12.50 per machine").check();
    await save.click();
    await expect(pool).toContainText("Budget too low");
    await operator.reload();
    await expect(pool).toContainText("0 planned · ₹0 held");
    await pool.getByLabel("Budget (₹)").fill("75");
    await save.click();
    await expect(pool).toContainText("1 planned · ₹12.50 held", {
      timeout: 15000,
    });
    await Promise.all(starts.slice(1).map((item) => item.request.click()));
    for (const { dialog } of starts) {
      await expect(dialog.getByRole("status")).toContainText(
        "Waiting for capacity · Not running",
      );
    }
    await operator.reload();
    await expect(pool).toContainText("4 planned · ₹50 held");
    await expect(pool).toContainText("Node limit reached");
    await expect(pool).not.toContainText("user_planner");
    await expect(
      operator.getByRole("region", { name: "Workload nodes" }),
    ).toContainText("No approved nodes");
    await page.reload();
    await first.button.click();
    await expect(first.dialog.locator("time")).toHaveAttribute(
      "datetime",
      deadline!,
    );
    await expect(first.dialog).toContainText("Additional capacity requested");
    await first.dialog.getByRole("button", { name: "Cancel request" }).click();
    await expect(first.dialog.getByRole("status")).toContainText(
      "Reservation released",
    );
    for (const { dialog } of starts.slice(1)) {
      await expect(dialog).toContainText("Additional capacity requested", {
        timeout: 15000,
      });
    }
    await page.goto(origin + "/account");
    await expect(
      page.getByRole("region", { name: "Shared limits" }),
    ).toContainText("0 of 4 CU active");
    await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
    await pool.getByLabel("Enable provisioning").uncheck();
    await save.click();
    await expect(pool).toContainText("0 planned · ₹0 held");
    await expect(starts[1]!.dialog).toContainText(
      "No additional capacity planned",
      { timeout: 10000 },
    );
    expect(host.workload.vms.size).toBe(0);
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  } finally {
    await operator.close();
  }
});
