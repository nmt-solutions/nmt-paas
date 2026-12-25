import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "existingHosts",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150_000);

test("a verified operator reconciles one lost host reply before placement", async ({
  page,
  browser,
  consoleApp: { db, host, origin, existingHosts },
}) => {
  const candidate = existingHosts[0]!;
  const { poolId, nodeId, ownerId, hostId } = candidate.approval;
  await db.query(
    `INSERT INTO "ProvisioningPools" (id,"operatorId",name,"costPaise",enabled,"maxNodes")
    VALUES ($1,$2,'Hill',0,true,1)`,
    [poolId, ownerId],
  );
  await db.query(
    `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
    VALUES ($1,$2,repeat('3',64),false)`,
    [poolId, hostId],
  );
  await db.query(
    `INSERT INTO "ExistingHosts" ("poolId","hostId","bundleDigest","nodeId",name,"publicKey",endpoint,template)
    VALUES ($1,$2,repeat('3',64),$3,'Elm',$4,$5,'existing-linux-v1')`,
    [poolId, hostId, nodeId, candidate.node.publicKey, candidate.route.baseUrl],
  );
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy") VALUES (711,'Studio North','user_elm','user_elm');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy") VALUES (711,'Shop','frontend','user_elm');
  `);
  host.identity.id = "user_elm";
  host.permissions.clear();
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const button = page.getByRole("button", { name: "Hardware for Shop" });
  const dialog = page.getByRole("dialog");
  await button.click();
  await dialog.getByRole("button", { name: "Save hardware" }).click();
  await button.click();
  await dialog.getByRole("button", { name: "Request start" }).click();
  await expect(dialog).toContainText("Additional capacity requested");

  host.identity.id = ownerId;
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  let resume!: () => void;
  candidate.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const pool = operator.getByRole("group", { name: "Hill" });
    const nodes = operator.getByRole("region", { name: "Workload nodes" });
    await expect(pool).toContainText("1 planned");
    candidate.losePrepare = true;
    await pool.getByRole("button", { name: "Add Elm" }).click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect.poll(() => !!candidate.operation).toBe(true);
    await expect(pool).toContainText("Checking host");
    await expect(nodes).toContainText("No approved nodes");
    resume();
    await expect(pool).toContainText("Outcome unknown");
    await operator.reload();
    await expect(pool).toContainText("Outcome unknown");
    await expect(dialog).toContainText("Waiting for capacity");
    await pool.getByRole("button", { name: "Check outcome" }).click();
    await expect(pool).toContainText("Enrolled");
    await expect(nodes).toContainText("Preflight passed");
    await operator.reload();
    await expect(nodes.getByRole("group", { name: "Elm" })).toHaveCount(1);
    await expect(pool).toContainText("1 of 1 slots used · 0 planned");
    await expect(dialog).toContainText("Hardware reserved", {
      timeout: 15_000,
    });
    await expect(nodes).toContainText("1 reservation");
    expect(candidate.duplicate).toBe(false);
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await nodes.getByRole("button", { name: "Revoke" }).click();
    await operator
      .getByRole("dialog")
      .getByRole("button", { name: "Revoke node" })
      .click();
    await expect(nodes).toContainText("Revoked");
    await operator.reload();
    await expect(pool).toContainText("Elm · Revoked");
    await expect(pool).toContainText("1 of 1 slots used");
    await expect(pool.getByRole("button", { name: "Add Elm" })).toHaveCount(0);
    await expect(nodes).not.toContainText("vCPU");
  } finally {
    resume();
    await operator.close();
  }
});
