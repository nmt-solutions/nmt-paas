import { expect } from "@playwright/test";
import { openConsole, test, verifyAdmin } from "../console/fixture";
import { seed } from "../console/capacity-fixture";

test.use({
  integrations: "writerRecovery",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(300_000);

test("an isolated management restore needs a signed stop before reattaching a writer's retained data", async ({
  page,
  consoleApp,
}) => {
  const { host, origin, management } = consoleApp;
  const postgres = host.postgres;
  if (!management || !postgres)
    throw new Error("Expected isolated recovery services");
  await seed(management, host, 8000);
  await management.exec(`INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Ledger','database','user_capacity')`);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Hardware for Ledger").click();
  await button("Save hardware").click();
  await management.snapshot();
  await button("Hardware for Ledger").click();
  await button("Request start").click();
  await button("Provision PostgreSQL").click();
  await expect(dialog).toContainText("PostgreSQL 18.6 running", {
    timeout: 30000,
  });
  const [writer] = host.workload.vms.values();
  await button("Show password").click();
  const password = await dialog.getByLabel("Consumer password").inputValue();
  await button("Hide password").click();
  const sql = await postgres.client("private", password);
  try {
    await sql.query("CREATE TABLE ledger(id integer PRIMARY KEY)");
    await sql.query("INSERT INTO ledger VALUES (115)");
  } finally {
    await sql.end();
  }
  await page.goto("about:blank");
  host.tunnel.unreachable.add(writer!.executionId);
  const restored = await management.restore(() => {});
  await openConsole(page, restored);
  await page.goto(restored + "/projects");
  await button("Hardware for Ledger").click();
  await expect(dialog).toContainText("Hardware held");
  await expect(button("Request start")).toHaveCount(0);
  await expect(button("Show password")).toHaveCount(0);
  expect(host.workload.vms.size).toBe(1);
  await page.context().clearCookies();
  host.identity.id = "user_operator";
  host.permissions.add("admin");
  await openConsole(page, restored);
  await page.goto(restored + "/admin");
  await verifyAdmin(page, restored);
  const node = page.getByRole("group", { name: "Private" });
  const health = page.getByRole("region", { name: "Operational health" });
  await expect(node).toContainText("Quarantined");
  await expect(node).toContainText("1 reservation");
  await expect(management.clearIdleNode()).rejects.toThrow("still held");
  host.tunnel.unreachable.delete(writer!.executionId);
  await button("Stop and verify").click();
  await expect(page.getByText(/^Stop confirmed/)).toBeVisible({
    timeout: 20000,
  });
  expect(host.workload.vms.size).toBe(0);
  await page.reload();
  await expect(node).toContainText("Quarantined");
  await expect(health).toContainText("Node in quarantine");
  await expect(health).not.toContainText("No current incidents");
  await health.getByText("Incident reference").click();
  await expect(health.getByText(writer!.nodeId)).toBeVisible();
  await health.getByRole("link", { name: "Review node" }).click();
  await expect(node).toBeInViewport();
  await expect(node.getByRole("button", { name: "Resume" })).toHaveCount(0);
  await management.clearIdleNode();
  await page.reload();
  await expect(health).toContainText("No current incidents");
  await node.getByRole("button", { name: "Resume" }).click();
  await node.getByRole("button", { name: "Check again" }).click();
  await expect(node).toContainText("Preflight passed");
  host.identity.id = "user_capacity";
  host.permissions.clear();
  await page.context().clearCookies();
  await openConsole(page, restored);
  await page.goto(restored + "/projects");
  await button("Hardware for Ledger").click();
  await expect(dialog).toContainText("Data retained");
  await button("Request start").click();
  await button("Start database").click();
  await expect(dialog).toContainText("PostgreSQL 18.6 running", {
    timeout: 30000,
  });
  const [current] = host.workload.vms.values();
  expect(current?.volumeId).toBe(writer!.volumeId);
  expect(current?.generation).toBe(writer!.generation + 1);
  const reopened = await postgres.client("private", password);
  try {
    expect((await reopened.query("SELECT id FROM ledger")).rows).toEqual([
      { id: 115 },
    ]);
  } finally {
    await reopened.end();
  }
});
