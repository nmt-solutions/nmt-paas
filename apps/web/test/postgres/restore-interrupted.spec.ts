import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { provision } from "./restore-fixture";
import { test, openConsole } from "../console/fixture";

test.setTimeout(180_000);
test.use({
  integrations: "postgresRestoreFailure",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("an interrupted target never replaces the retained source on a later start", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  const {
    client,
    sql,
    guest,
    click,
    hardware,
    dialog,
    password,
    command,
    path,
    scope,
  } = await provision(page, db, host, origin);
  await client.end();
  const view = await (await command({ action: "read" })).json();
  const backupId = view.backups.points[0].id;
  const request = {
    ...scope,
    action: "restore",
    submissionId: randomUUID(),
    backupId,
  };
  const foreign = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(foreign, origin);
    const denied = await foreign.request.post(path, {
      headers: { Origin: origin },
      data: request,
    });
    expect(denied.status()).toBe(404);
    expect((await denied.body()).length).toBe(0);
  } finally {
    host.identity.id = "user_capacity";
    await foreign.close();
  }
  expect(
    (await command({ ...request, volumeId: guest.volumeId })).status(),
  ).toBe(400);
  expect(
    (await command({ ...request, executionId: randomUUID() })).status(),
  ).toBe(404);
  // A stale browser cannot redirect a selection to an unknown backup.
  await page.route(path, async (route) => {
    const input = route.request().postDataJSON();
    if (input.action === "restore") {
      await route.continue({
        postData: JSON.stringify({ ...input, backupId: randomUUID() }),
      });
      return;
    }
    await route.continue();
  });
  await click("Restore backup");
  await click("Confirm restore");
  await expect(
    dialog.getByText("Restore point unavailable. Check the latest backups."),
  ).toBeVisible();
  await page.unroute(path);
  expect(host.workload.vms.has(guest.executionId)).toBe(true);
  host.loseReply.add(guest.executionId);
  await click("Restore backup");
  await click("Confirm restore");
  const held = dialog.getByText(/Recovery required/);
  await expect(held).toBeVisible({ timeout: 30_000 });
  expect(host.workload.vms.size).toBe(0);
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(held).toBeVisible();
  // A lost stop reply leaves a durable claim. Only the signed inspection
  // may start the target, and a vanished object must prevent its admission.
  sql.bucket!.failure.get = 503;
  await click("Inspect");
  await expect(dialog.getByText(/Verifying restored database/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(dialog.getByRole("button", { name: "Inspect" })).toBeEnabled();
  await click("Inspect");
  await expect(dialog.getByText(/Restore interrupted/)).toBeVisible();
  expect(host.workload.vms.size).toBe(0);
  sql.bucket!.failure.get = 0;
  await page.reload();
  await hardware.click();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 25_000,
  });
  const writer = [...host.workload.vms.values()][0]!;
  expect(writer.volumeId).toBe(guest.volumeId);
  expect(writer.executionId).not.toBe(guest.executionId);
  const original = await sql.client("private", password);
  expect((await original.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await original.end();
});
