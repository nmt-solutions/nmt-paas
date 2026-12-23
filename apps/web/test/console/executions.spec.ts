import { openConsole, test } from "./fixture";
import { expect } from "@playwright/test";
import { seed } from "./capacity-fixture";

test.use({ integrations: "execution" });
test.setTimeout(120_000);

test("a reserved service runs a bounded check in its own VM, survives reload and can be inspected and stopped", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host);
  await db.exec(`INSERT INTO "ProjectServices" ("projectId", name, kind, "createdBy")
    VALUES (501, 'Notifier', 'job', 'user_capacity')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const hardware = page.getByRole("button", { name: "Hardware for Store" });
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await hardware.click();
  await button("Save hardware").click();
  await hardware.click();
  await button("Request start").click();
  await expect(dialog.getByRole("status")).toContainText("Hardware reserved");
  await expect(button("Start VM check")).toBeVisible();
  await button("Start VM check").click();
  await expect(dialog.getByRole("status")).toContainText("VM running");
  const [vm] = host.workload.vms.values();
  expect(vm).toMatchObject({
    ownerId: "user_capacity",
    projectId: 501,
    workload: "frontend",
    cpuMillicores: 500,
    memoryBytes: 256000000,
    storageBytes: 256000000,
    hostCpuMillicores: 750,
    hostMemoryBytes: 1329741824,
    maxPids: 128,
    maxOpenFiles: 1024,
    logBytes: 10000000,
    logRate: 100000,
  });
  await page.reload();
  await hardware.click();
  await dialog.getByText("Execution details").click();
  await expect(dialog.getByText(vm!.executionId)).toBeVisible();
  await expect(dialog.getByText(vm!.volumeId)).toBeVisible();
  await expect(button("Release reservation")).toHaveCount(0);
  await button("Inspect").click();
  await expect(dialog.getByRole("status")).toContainText("VM running");
  await button("Stop VM").click();
  await expect(dialog.getByRole("status")).toContainText("VM stopped");
  expect(host.workload.vms.size).toBe(0);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByRole("status")).toContainText("VM stopped");
  await expect(button("Request start")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await button("Request start").click();
  host.workload.failure = "lost-start";
  await button("Start VM check").click();
  const state = dialog.getByRole("status");
  await expect(state).toContainText("Recovery required · Hardware held");
  expect(host.workload.vms.size).toBe(1);
  const [second] = host.workload.vms.values();
  expect(second!.executionId).not.toBe(vm!.executionId);
  expect(second!.volumeId).not.toBe(vm!.volumeId);
  expect(second!.credentialId).not.toBe(vm!.credentialId);
  await page.reload();
  await hardware.click();
  await expect(button("Request start")).toHaveCount(0);
  await button("Inspect").click();
  await expect(state).toContainText("VM running");
  host.workload.failure = "lost-stop";
  await button("Stop VM").click();
  await expect(state).toContainText("Recovery required · Hardware held");
  expect(host.workload.vms.size).toBe(0);
  await button("Inspect").click();
  await expect(state).toContainText("VM stopped");
  await button("Request start").click();
  host.workload.failure = "limits";
  await button("Start VM check").click();
  await expect(state).toContainText("VM check failed · Cleaned up");
  expect(host.workload.vms.size).toBe(0);
  await page.reload();
  await hardware.click();
  await expect(state).toContainText("VM check failed · Cleaned up");
  await expect(button("Request start")).toBeInViewport();

  await button("Close dialog").click();
  const openHook = async () => {
    await page.getByRole("button", { name: "Hardware for Notifier" }).click();
    await dialog.getByLabel("Workload").selectOption("hook");
  };
  await openHook();
  await button("Save hardware").click();
  await openHook();
  await button("Request start").click();
  await button("Start VM check").click();
  await expect(state).toContainText("VM running");
  // Wait for the real Free hook deadline with no open dialog or client
  // polling. Management still needs a signed stop for the original scope.
  const [hook] = host.workload.vms.values();
  expect(hook!.workload).toBe("customer-hook-attempt");
  expect(hook!.expiresAt - hook!.issuedAt).toBe(30000);
  await button("Close dialog").click();
  await expect.poll(() => host.workload.vms.size, { timeout: 45000 }).toBe(0);
  expect(Date.now()).toBeGreaterThanOrEqual(hook!.expiresAt);
  await openHook();
  await expect(state).toContainText("VM stopped");

  // Disconnect both directions. The fixture's independent deadline frees
  // the guest, but management still has no evidence that it may reuse it.
  await button("Request start").click();
  await button("Start VM check").click();
  await expect(state).toContainText("VM running");
  const [partitioned] = host.workload.vms.values();
  host.tunnel.partitioned = true;
  await button("Close dialog").click();
  await expect.poll(() => host.workload.vms.size, { timeout: 40_000 }).toBe(0);
  expect(Date.now()).toBeGreaterThanOrEqual(partitioned!.expiresAt);
  await page.reload();
  await openHook();
  await expect(state).toContainText("Recovery required · Hardware held");
  await expect(button("Request start")).toHaveCount(0);
  host.tunnel.partitioned = false;
  await button("Inspect").click();
  await expect(state).toContainText("VM stopped");
  await expect(button("Request start")).toBeVisible();

  await button("Close dialog").click();
  await hardware.click();
  await button("Request start").click();
  await button("Start VM check").click();
  await expect(state).toContainText("VM running");
  await db.exec(`UPDATE "WorkloadNodes" SET "revokedAt" = now()`);
  await expect(state).toContainText("Node unavailable · Hardware held");
  await page.reload();
  await hardware.click();
  await expect(state).toContainText("Node unavailable · Hardware held");
  await expect(button("Inspect")).toHaveCount(0);
  await expect(button("Stop VM")).toHaveCount(0);
  await expect(button("Release reservation")).toHaveCount(0);
  await expect(button("Request start")).toHaveCount(0);
  expect(host.workload.vms.size).toBe(1);
});
