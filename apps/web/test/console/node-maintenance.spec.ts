import { expect } from "@playwright/test";
import { seed } from "./capacity-fixture";
import { openConsole, test } from "./fixture";

test.use({
  integrations: "capacity",
  trace: "off",
  screenshot: "off",
  video: "off",
});
test.setTimeout(120_000);

test("after maintenance only a fresh approved preflight releases the owner's waiting request", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host);
  // Both accounts administer infrastructure. Only the second owns this node.
  host.permissions.add("admin");
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const hardware = page.getByRole("button", { name: "Hardware for Store" });
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  await hardware.click();
  await dialog.getByRole("button", { name: "Save hardware" }).click();

  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  const approved = host.workload.evidence.bundleDigest;
  try {
    host.identity.id = "user_operator";
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const node = operator.getByRole("group", { name: "Private" });
    const health = operator.getByRole("region", { name: "Operational health" });
    await expect(node).toContainText("Preflight passed");
    await node.getByRole("button", { name: "Drain" }).click();
    await operator.getByRole("button", { name: "Drain node" }).click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(node).toContainText("Drained");
    await operator.reload();
    await expect(node).toContainText("No reservations");
    await hardware.click();
    await dialog.getByRole("button", { name: "Request start" }).click();
    await expect(status).toContainText("Waiting for capacity");
    const deadline = await dialog.locator("time").getAttribute("datetime");

    // The loopback peer signs evidence for a different bundle after maintenance.
    host.workload.evidence.bundleDigest = "a".repeat(64);
    await node.getByRole("button", { name: "Resume" }).click();
    await expect(node).toContainText("Check required");
    const check = node.getByRole("button", { name: "Check again" });
    await check.click();
    await expect(node).toContainText("Runtime verification failed");
    await operator.reload();
    await expect(node).toContainText("Runtime verification failed");
    await expect(node).not.toContainText("vCPU");
    await expect(health).toContainText("Node needs a check");
    await health.getByRole("link", { name: "Review preflight" }).click();
    await expect(node).toBeInViewport();
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);

    await page.goto(origin + "/admin");
    await expect(
      page.getByRole("region", { name: "Operational health" }),
    ).toContainText("No current incidents");
    await expect(
      page.getByRole("region", { name: "Workload nodes" }),
    ).toContainText("No approved nodes");
    await page.goto(origin + "/projects");
    await hardware.click();
    await expect(status).toContainText("Waiting for capacity");
    await expect(dialog.locator("time")).toHaveAttribute("datetime", deadline!);

    host.workload.evidence.bundleDigest = approved;
    await check.click();
    await expect(node).toContainText("Preflight passed");
    await expect(health).toContainText("No current incidents");
    await expect(status).toContainText("Hardware reserved", {
      timeout: 15_000,
    });
    await page.reload();
    await hardware.click();
    await expect(status).toContainText("Hardware reserved");
    await expect(status).toContainText("Not running");
    expect(host.workload.vms.size).toBe(0);
    await operator.reload();
    await expect(node).toContainText("1 reservation");
    const audit = operator.getByRole("region", { name: "Audit history" });
    await audit.getByLabel("Event type").selectOption("policy");
    await expect(audit).toContainText("Node drain requested");
    await expect(audit).toContainText("Node resumed");
  } finally {
    host.workload.evidence.bundleDigest = approved;
    host.permissions.clear();
    host.identity.id = "user_owner";
    await operator.close();
  }
});
