import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "hostFailure",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150_000);

test("denies foreign and unapproved operations and confirms cleanup after failed preflight", async ({
  page,
  consoleApp: { db, host, origin, existingHosts },
}) => {
  const candidate = existingHosts[0]!;
  const foreign = existingHosts[1]!;
  foreign.approval.ownerId = "user_foreign";
  const { poolId, ownerId } = candidate.approval;
  const hardware = {
    catalogVersion: "2026-11-07.3",
    profileId: "free-256",
    cpuMillicores: 500,
    memoryBytes: 256_000_000,
    storageBytes: 256_000_000,
    milliCu: 500,
  };
  for (const item of [candidate, foreign]) {
    const { poolId, ownerId, hostId, nodeId } = item.approval;
    const name = item === candidate ? "Oak" : "Foreign";
    await db.query(
      `INSERT INTO "ProvisioningPools" (id,"operatorId",name,"costPaise",enabled)
        VALUES ($1,$2,$3,0,true)`,
      [poolId, ownerId, name],
    );
    await db.query(
      `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
        VALUES ($1,$2,repeat('3',64),false)`,
      [poolId, hostId],
    );
    await db.query(
      `INSERT INTO "ExistingHosts" ("poolId","hostId","bundleDigest","nodeId",name,"publicKey",endpoint,template)
        VALUES ($1,$2,repeat('3',64),$3,$4,$5,$6,'existing-linux-v1')`,
      [poolId, hostId, nodeId, name, item.node.publicKey, item.route.baseUrl],
    );
  }
  await db.query(
    `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
      VALUES ($1,repeat('3',64),repeat('3',64),false)`,
    [poolId],
  );
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (let index = 0; index < 3; index++) {
    const user = "user_site_" + index;
    await db.query(
      `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Free')`,
      [user],
    );
    await db.query(
      `
        WITH project AS (
          INSERT INTO "Projects" (id,name,"userId","createdBy") VALUES ($1,'Site',$2,$2)
          RETURNING id,"productionEnvironmentId"
        ), service AS (
          INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy",hardware)
          SELECT id,'Home','frontend',$2,$3 FROM project RETURNING id,hardware
        ), request AS (
          INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,reason,deadline,plan)
          SELECT $2,gen_random_uuid(),project.id,project."productionEnvironmentId",service.id,'frontend',service.hardware,
            'waiting','host',now()+interval '15 minutes','Free' FROM project,service RETURNING "requestId"
        )
        INSERT INTO "ProvisioningOperations" (id,"ownerId","requestId","poolId","hostId","bundleDigest",revision,"costPaise")
        SELECT $4,$2,"requestId",$5,$6,repeat('3',64),0,0 FROM request`,
      [
        810 + index,
        user,
        JSON.stringify(hardware),
        ids[index],
        index === 1 ? foreign.approval.poolId : poolId,
        String(index + 1).repeat(64),
      ],
    );
  }
  candidate.node.evidence.kvm = false;
  host.identity.id = ownerId;
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.goto(origin + "/admin");
  const policy = page.getByRole("region", { name: "Machine provisioning" });
  const pool = policy.getByRole("group", { name: "Oak" });
  await expect(pool).toContainText("2 planned");
  await expect(policy).not.toContainText("Foreign");
  const add = pool.getByRole("button", { name: "Add Oak" });
  await add.click();
  await expect(page.getByLabel("Authenticator code")).toBeVisible();
  for (const id of ids.slice(1)) {
    await page.route(
      /\/api\/trpc\/admin\.manageExistingHost/,
      async (route) => {
        const body = route.request().postDataJSON();
        body[0].json.id = id;
        await route.continue({ postData: JSON.stringify(body) });
      },
      { times: 1 },
    );
    if (id === ids[1]) {
      await page.getByLabel("Authenticator code").fill("235711");
      await page.getByRole("button", { name: "Verify", exact: true }).click();
    } else {
      await add.click();
    }
    await expect(pool.getByRole("alert")).toContainText("check host approval");
    await page.reload();
    await expect(pool).toContainText("2 planned");
  }
  expect(foreign.operation).toBeUndefined();
  expect(candidate.operation).toBeUndefined();
  await add.click();
  await expect(pool).toContainText("Preflight failed");
  await page.reload();
  await expect(pool).toContainText("No capacity added");
  const health = page.getByRole("region", { name: "Operational health" });
  await expect(health).toContainText("Provisioning needs review");
  await expect(health).toContainText(ids[0]!);
  await expect(health).not.toContainText(ids[1]!);
  await health.getByRole("link", { name: "Review machines" }).click();
  await expect(
    page.getByRole("region", { name: "Workload nodes" }),
  ).toContainText("No approved nodes");
  candidate.loseCleanup = true;
  await pool.getByRole("button", { name: "Clean up" }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText("Remove the temporary identity");
  await confirm.getByRole("button", { name: "Remove identity" }).click();
  await expect(pool).toContainText("Cleanup unconfirmed");
  await page.reload();
  await pool.getByRole("button", { name: "Check cleanup" }).click();
  await expect(pool).toContainText("Identity removed");
  await page.reload();
  await expect(pool).toContainText("Slot held for review");
  await expect(health).toContainText("Machine slot held");
  await expect(pool.getByRole("button", { name: "Add Oak" })).toHaveCount(0);
  expect(candidate.cleaned).toBe(true);
  expect(candidate.operation).toBe(ids[0]);
});
