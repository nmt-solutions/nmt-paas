import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "maas",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150_000);

test("a verified operator recovers lost MAAS allocation and deployment replies before one worker serves the waiting request", async ({
  page,
  browser,
  consoleApp: { db, host, origin, existingHosts, maas },
}) => {
  const candidate = existingHosts[0]!;
  const { poolId, nodeId, ownerId, hostId } = candidate.approval;
  const { state, machine } = maas!;
  await db.query(
    `INSERT INTO "ProvisioningPools" (id,"operatorId",name,"costPaise",enabled,"maxNodes","costApproved","budgetPaise")
    VALUES ($1,$2,'North',1250,true,1,true,1250)`,
    [poolId, ownerId],
  );
  await db.query(
    `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
    VALUES ($1,$2,repeat('3',64),false)`,
    [poolId, hostId],
  );
  await db.query(
    `INSERT INTO "ExistingHosts" ("poolId","hostId","bundleDigest","nodeId",name,"publicKey",endpoint,template,
       "maasControllerId","maasSystemId","maasHardwareUuid","maasDiskSerial")
    VALUES ($1,$2,repeat('3',64),$3,'Elm',$4,$5,'existing-linux-v1',$6,$7,$8,$9)`,
    [
      poolId,
      hostId,
      nodeId,
      candidate.node.publicKey,
      candidate.route.baseUrl,
      machine.controllerId,
      machine.systemId,
      machine.hardwareUuid,
      machine.diskSerial,
    ],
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
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const pool = operator.getByRole("group", { name: "North" });
    const nodes = operator.getByRole("region", { name: "Workload nodes" });
    const check = pool.getByRole("button", { name: "Check MAAS" });
    await expect(pool).toContainText("1 planned · ₹12.50 held");
    state.loseAllocation = true;
    state.loseDeployment = true;
    await pool
      .getByRole("button", { name: "Provision Elm" })
      .click({ timeout: 10000 });
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(pool).toContainText("Allocation unconfirmed");
    expect(state.status).toBe("Allocated");
    expect(state.deployment).toBeNull();
    await operator.reload();
    await expect(pool).toContainText("Allocation unconfirmed");
    state.owner = "another-operator";
    await check.click();
    await expect(pool).toContainText("Check inventory and access");
    await operator.reload();
    await expect(pool).toContainText("Check inventory and access");
    expect(state.deployment).toBeNull();
    state.owner = maas!.review.account;
    await check.click();
    await expect(pool).toContainText("Deployment unconfirmed");
    expect(state.deployment).toBe(state.allocation);
    expect(state.invalidBootstrap).toBe(false);
    await operator.reload();
    await check.click();
    await expect(pool).toContainText("Deployment in progress");
    await expect(nodes).toContainText("No approved nodes");
    await expect(dialog).toContainText("Waiting for capacity");
    expect(candidate.operation).toBeUndefined();
    state.status = "Deployed";
    candidate.node.evidence.kvm = false;
    await check.click();
    await expect(pool).toContainText("Preflight failed");
    await operator.reload();
    await expect(nodes).toContainText("No approved nodes");
    await expect(pool).toContainText(
      "1 of 1 slots used · 0 planned · ₹12.50 held",
    );
    candidate.node.evidence.kvm = true;
    await check.click();
    await expect(pool).toContainText("Elm · Enrolled");
    await expect(nodes).toContainText("Preflight passed");
    await operator.reload();
    await expect(nodes.getByRole("group", { name: "Elm" })).toHaveCount(1);
    await expect(pool).toContainText(
      "1 of 1 slots used · 0 planned · ₹12.50 held",
    );
    await expect(dialog).toContainText("Hardware reserved", {
      timeout: 15_000,
    });
    await expect(nodes).toContainText("1 reservation");
    expect(candidate.operation).toBe(state.allocation);
    expect(state.duplicate || candidate.duplicate).toBe(false);
    expect(state.exposed).toBe(false);
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  } finally {
    await operator.close();
  }
});
