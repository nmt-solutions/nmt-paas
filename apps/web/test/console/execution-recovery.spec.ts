import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "recovery",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test("a partition alerts the operator and a lost stop keeps the next service waiting for proof", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const hardware = (name: string) =>
    page.getByRole("button", { name: "Hardware for " + name });
  const dialog = page.getByRole("dialog");
  const action = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const status = dialog.getByRole("status");
  for (const name of ["Help", "Store"]) {
    await hardware(name).click();
    await action("Save hardware").click();
  }
  await hardware("Store").click();
  await action("Request start").click();
  await action("Start VM check").click();
  await expect(status).toContainText("VM running");
  const [vm] = host.workload.vms.values();
  host.tunnel.partitioned = true;
  await expect(status).toContainText("Recovery required", { timeout: 20_000 });
  await page.reload();
  await hardware("Store").click();
  await expect(status).toContainText("Hardware held");
  await expect(action("Request start")).toHaveCount(0);
  await action("Close dialog").click();
  await hardware("Help").click();
  await action("Request start").click();
  await expect(status).toContainText("Waiting for capacity");
  expect(host.workload.vms.size).toBe(1);

  host.identity.id = "user_operator";
  host.permissions.add("admin");
  const operator = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  operator.setDefaultTimeout(15_000);
  try {
    await openConsole(operator, origin);
    await operator.goto(origin + "/admin");
    const health = operator.getByRole("region", { name: "Operational health" });
    await expect(health).toContainText("Runtime needs recovery");
    await health.getByText("Incident reference").click();
    await expect(health).toContainText(vm!.executionId);
    await health.getByRole("link", { name: "Review execution" }).click();
    const incidents = operator.getByRole("region", {
      name: "Execution recovery",
    });
    await expect(incidents.getByRole("alert")).toContainText("Heartbeat lost");
    await incidents.getByText("Execution details").click();
    await expect(incidents).toContainText(vm!.executionId);
    await expect(incidents).toContainText("Generation 1");
    await expect(incidents).not.toContainText(vm!.credentialId);
    const stop = incidents.getByRole("button", { name: "Stop and verify" });
    await expect(stop).toBeInViewport();
    expect(
      await operator.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
    await stop.click();
    await operator.getByLabel("Authenticator code").fill("235711");
    await operator.getByRole("button", { name: "Verify", exact: true }).click();
    await expect(incidents.getByRole("alert")).toContainText(
      "Stop unconfirmed",
    );
    expect(host.workload.vms.size).toBe(1);
    host.tunnel.partitioned = false;
    host.workload.failure = "lost-stop";
    await stop.click();
    await expect.poll(() => host.workload.vms.size).toBe(0);
    await operator.reload();
    await expect(incidents.getByRole("alert")).toContainText("Hardware held");
    await expect(health).toContainText("Runtime needs recovery");
    await page.reload();
    await hardware("Help").click();
    await expect(status).toContainText("Waiting for capacity");
    await stop.click();
    await expect(incidents).toContainText("Stop confirmed");
    await operator.reload();
    await expect(incidents).toContainText("Hardware released");
    await expect(health).toContainText("No current incidents");
    const history = operator.getByRole("region", { name: "Audit history" });
    await history.getByLabel("Event type").selectOption("command");
    await expect(history).toContainText("Recovery stop requested");
    await expect(history).toContainText("Recovery stop confirmed");
    await expect(history).not.toContainText("user_capacity");
    await expect(history).not.toContainText(vm!.credentialId);
    await expect(stop).toHaveCount(0);
    await expect(status).toContainText("Hardware reserved", {
      timeout: 15_000,
    });
    await action("Close dialog").click();
    await hardware("Store").click();
    await expect(status).toContainText("VM stopped");
  } finally {
    await operator.close();
  }
});
