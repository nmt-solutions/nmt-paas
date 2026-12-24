import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "suspension",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("exhaustion stops apps and a build across projects while keeping the owner's data and controls", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180_000);
  const refresh = await seed(db, host, 16000);
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (502,'Ledger','backend','user_capacity')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const name of ["Store", "Ledger", "Help"]) {
    await refresh();
    await button("Hardware for " + name).click();
    await button("Save hardware").click();
    await button("Source for " + name).click();
    await dialog.getByLabel("GitHub repository").selectOption("4567");
    await button("Save source").click();
    await button("Release " + name).click();
    host.releases.holdBuild = name === "Help";
    await button("Build and run").click();
    await expect(status).toHaveText(name === "Help" ? "Building" : "Running", {
      timeout: 30000,
    });
    await button("Close dialog").click();
  }
  const guests = [...host.workload.vms.values()];
  expect(guests.map((vm) => vm.workload).sort()).toEqual([
    "backend",
    "build",
    "frontend",
  ]);
  const frontend = guests.find((vm) => vm.workload === "frontend")!;
  const endpoint = host.releases.url + "?service=" + frontend.serviceId;
  expect((await page.request.get(endpoint)).status()).toBe(200);
  host.loseReply.add(frontend.executionId);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  expect((await page.request.get(endpoint)).status()).toBe(503);
  await page.reload();
  await button("Release Store").click();
  await expect(status).toHaveText("Recovery required");
  await expect(dialog).toContainText("Hardware remains held");
  await button("Check service").click();
  await expect(status).toHaveText("Compute allowance exhausted");
  await expect(button("Start service")).toHaveCount(0);
  await expect(button("Build and run")).toHaveCount(0);
  await expect(button("Build only")).toHaveCount(0);
  await dialog.getByText("Service details").click();
  await expect(dialog).toContainText(frontend.volumeId);
  await expect(dialog).toContainText("Desired running · Observed stopped");
  await button("Stop service").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  await page.reload();
  for (const name of ["Ledger", "Help"]) {
    await button("Release " + name).click();
    await expect(status).toHaveText("Compute allowance exhausted");
    await expect(
      dialog.getByRole("link", { name: "View allowance" }),
    ).toHaveAttribute("href", "/account");
    await button("Close dialog").click();
  }
  await button("Manage Shop").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await button("Delete project").click();
  await expect(button("Release Store")).toHaveCount(0);
  await expect(button("Release Ledger")).toBeVisible();
  expect(host.workload.vms.size).toBe(0);
});
