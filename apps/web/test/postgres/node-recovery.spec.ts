import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.use({
  integrations: "nodeRecovery",
  screenshot: "off",
  trace: "off",
  video: "off",
});
test.setTimeout(210_000);

test("a partitioned writer stays pinned through drain and a revoked spare cannot release its guest", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host, 8000);
  const spareId = crypto.randomUUID();
  await db.query(
    `INSERT INTO "WorkloadNodes" (id,"ownerId",name,"hostId","publicKey","bundleDigest")
     VALUES ($1,'user_operator','South',repeat('4',64),$2,repeat('6',64))`,
    [spareId, host.spare.publicKey],
  );
  await db.exec(`INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Ledger','database','user_capacity')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const hardware = (name: string) =>
    page.getByRole("button", { name: "Hardware for " + name });
  const dialog = page.getByRole("dialog");
  const action = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  for (const name of ["Store", "Ledger"]) {
    await hardware(name).click();
    await action("Save hardware").click();
  }
  await hardware("Ledger").click();
  await action("Request start").click();
  await action("Provision PostgreSQL").click();
  await expect(dialog).toContainText("PostgreSQL 18.6 running", {
    timeout: 30000,
  });
  const [writer] = host.workload.vms.values();
  const postgres = host.postgres!;
  await action("Show password").click();
  const secret = await dialog.getByLabel("Consumer password").inputValue();
  await action("Hide password").click();
  const sql = await postgres.client("private", secret);
  await sql.query("CREATE TABLE ledger(id integer PRIMARY KEY)");
  await sql.query("INSERT INTO ledger VALUES (108)");
  const disconnected = new Promise<void>((resolve) => sql.once("end", resolve));

  host.identity.id = "user_operator";
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const nodes = operator.getByRole("region", { name: "Workload nodes" });
    const primary = nodes.getByRole("group", { name: "Private" });
    const spare = nodes.getByRole("group", { name: "South" });
    const recovery = operator.getByRole("region", {
      name: "Execution recovery",
    });
    await spare.getByRole("button", { name: "Enroll" }).click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(spare).toContainText("Preflight passed");
    host.tunnel.unreachable.add(writer!.executionId);
    await expect(primary.getByRole("button", { name: "Drain" })).toBeVisible();
    await primary.getByRole("button", { name: "Drain" }).click();
    await operator.getByRole("button", { name: "Drain node" }).click();
    await expect(recovery).toContainText("Stop unconfirmed", {
      timeout: 20000,
    });
    await disconnected;
    await operator.reload();
    await expect(primary).toContainText("Draining");
    await expect(primary).toContainText("1 reservation");
    await expect(primary).not.toContainText("vCPU");
    await expect(primary.getByRole("button", { name: "Resume" })).toHaveCount(
      0,
    );
    await expect(recovery).toContainText("Hardware held");
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await page.reload();
    await hardware("Ledger").click();
    await expect(dialog).toContainText("Node draining · Hardware held");
    await expect(dialog).toContainText("Data stays on this node");
    await expect(action("Request start")).toHaveCount(0);
    await expect(action("Show password")).toHaveCount(0);
    expect(await postgres.denied("private", secret)).toBe(true);
    await action("Close dialog").click();
    await hardware("Store").click();
    await action("Request start").click();
    await action("Start VM check").click();
    await expect(dialog).toContainText("VM running");
    const [guest] = host.spare.vms.values();
    expect(guest?.nodeId).toBe(spareId);
    expect(guest?.workload).toBe("frontend");
    expect(host.workload.vms.size).toBe(1);
    await spare.getByRole("button", { name: "Revoke" }).click();
    await expect(operator.getByRole("dialog")).toContainText(
      "Running work may continue",
    );
    await operator.getByRole("button", { name: "Revoke node" }).click();
    await expect(spare).toContainText("Revoked");
    await operator.reload();
    await expect(recovery).toContainText("Node revoked");
    await expect(recovery).toContainText("Verify the stop outside the console");
    await expect(recovery).not.toContainText("until the node confirms");
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await expect(
      recovery.getByRole("button", { name: "Stop and verify" }),
    ).toHaveCount(1);
    await page.reload();
    await hardware("Store").click();
    await expect(dialog).toContainText("Node revoked · Hardware held");
    await expect(action("Inspect")).toHaveCount(0);
    await expect(action("Request start")).toHaveCount(0);
    expect(host.spare.vms.size).toBe(1);
    host.tunnel.unreachable.delete(writer!.executionId);
    await recovery.getByRole("button", { name: "Stop and verify" }).click();
    await expect(primary).toContainText("Drained", { timeout: 20000 });
    await expect(recovery).toContainText("Stop confirmed");
    expect(host.workload.vms.size).toBe(0);
    await primary.getByRole("button", { name: "Resume" }).click();
    await expect(primary).toContainText("Check required");
    await primary.getByRole("button", { name: "Check again" }).click();
    await expect(primary).toContainText("Preflight passed");
    await page.reload();
    await hardware("Ledger").click();
    await expect(dialog).toContainText("Data retained");
    await action("Request start").click();
    await action("Start database").click();
    await expect(dialog).toContainText("PostgreSQL 18.6 running", {
      timeout: 30000,
    });
    await page.reload();
    await expect(page.getByText("PostgreSQL 18.6 running")).toBeVisible();
    const [current] = host.workload.vms.values();
    expect(host.workload.vms.size).toBe(1);
    expect(current?.volumeId).toBe(writer!.volumeId);
    expect(current?.generation).toBe(writer!.generation + 1);
    expect(current?.executionId).not.toBe(writer!.executionId);
    expect(host.spare.vms.size).toBe(1);
    const reopened = await postgres.client("private", secret);
    expect((await reopened.query("SELECT id FROM ledger")).rows).toEqual([
      { id: 108 },
    ]);
    await reopened.end();
  } finally {
    await sql.end();
    await operator.close();
  }
});
