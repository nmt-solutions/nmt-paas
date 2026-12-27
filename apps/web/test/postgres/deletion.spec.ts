import { expect } from "@playwright/test";
import { test, openConsole } from "../console/fixture";
import { provision } from "./restore-fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresDeletion",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("retirement keeps both disks until the owner confirms a specific deletion", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  const { client, sql, guest, dialog, click, password, refresh } =
    await provision(page, db, host, origin);
  const bucket = sql.bucket!;
  await click("Create snapshot");
  await expect(dialog.getByText("Snapshot · Verified")).toBeVisible({
    timeout: 30_000,
  });
  const original = new Set(bucket.objects.keys());
  await client.end();
  await refresh();
  await click("Restore snapshot");
  await click("Confirm restore");
  await expect(dialog.getByText(/Snapshot restored/)).toBeVisible({
    timeout: 45_000,
  });
  const replacement = [...host.workload.vms.values()].find(
    (vm) => vm.postgres,
  )!;
  expect(replacement.volumeId).not.toBe(guest.volumeId);
  await expect(dialog.getByText("Backups · Verified")).toBeVisible({
    timeout: 30_000,
  });
  const live = await sql.client("private", password);
  expect((await live.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await live.end();
  const otherObjects = [...bucket.objects.keys()].filter(
    (key) => !original.has(key),
  );
  expect(otherObjects.length).toBeGreaterThan(0);

  await click("Close dialog");
  const project = page.getByRole("region", { name: "Records" });
  host.loseReply.add(replacement.executionId);
  await project.getByRole("button", { name: "Retire Database" }).click();
  await expect(dialog).toContainText("Stored data is kept");
  await click("Retire service");
  await expect(project).toContainText("Stop unconfirmed");
  await expect(
    project.getByRole("button", { name: "Delete data" }),
  ).toHaveCount(0);
  await project
    .getByRole("button", { name: "Retry cleanup for Database" })
    .click();
  const retired = page.getByRole("region", { name: "Retired projects" });
  const openDisks = async (section = retired) => {
    await section.getByText("Retired services (1)").click();
    await section.getByText("Retained data", { exact: true }).click();
  };
  await openDisks(project);
  const disk = page.getByRole("group", { name: "Disk " + guest.volumeId });
  await disk.getByRole("button", { name: "Delete data" }).click();
  await expect(dialog).toContainText(guest.volumeId);
  await expect(dialog).toContainText("backups");
  await click("Cancel");
  expect(sql.hasVolume(guest.volumeId)).toBe(true);
  expect(sql.hasVolume(replacement.volumeId)).toBe(true);
  expect([...original].every((key) => bucket.objects.has(key))).toBe(true);
  await project.getByRole("button", { name: "Manage Records" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(dialog).toContainText("still count toward storage");
  await click("Delete project");
  await expect(project).toHaveCount(0);
  await page.reload();
  await expect(retired).toContainText("Records");
  await openDisks();
  await expect(
    retired.getByRole("group", { name: "Disk " + replacement.volumeId }),
  ).toBeVisible();
  await db.exec(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"='user_capacity'`,
  );
  const archive = disk.getByText(/Backups and history/);
  const charged = await archive.innerText();
  bucket.failure.loseDeleteReply = true;
  await disk.getByRole("button", { name: "Delete data" }).click();
  const submitted = page.waitForRequest((request) =>
    request.url().includes("project.deletePostgresData"),
  );
  await click("Permanently delete");
  const input = (await submitted).postDataJSON()["0"].json;
  await expect(
    disk.getByRole("button", { name: "Retry deletion" }),
  ).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await openDisks();
  await expect(disk).toContainText("Deletion incomplete");
  await expect(archive).toHaveText(charged);
  expect([...original].some((key) => !bucket.objects.has(key))).toBe(true);
  expect(otherObjects.every((key) => bucket.objects.has(key))).toBe(true);
  expect(sql.hasVolume(guest.volumeId)).toBe(true);
  const replay = (session: typeof page, change = {}) =>
    session.request.post(origin + "/api/trpc/project.deletePostgresData", {
      headers: { Origin: origin },
      data: { json: { ...input, ...change } },
    });
  const foreign = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(foreign, origin);
    expect((await replay(foreign)).status()).toBe(404);
  } finally {
    host.identity.id = "user_capacity";
    await foreign.close();
  }
  expect(
    (await replay(page, { volumeId: replacement.volumeId })).status(),
  ).toBe(404);
  expect((await replay(page, { projectId: 501 })).status()).toBe(404);
  expect((await replay(page, { confirm: false })).status()).toBe(400);
  bucket.failure.loseDeleteReply = false;
  await disk.getByRole("button", { name: "Retry deletion" }).click();
  await expect(disk).toContainText("Data deleted", { timeout: 20_000 });
  expect((await replay(page)).ok()).toBe(true);
  await page.reload();
  await openDisks();
  await expect(disk).toContainText("Data deleted");
  expect(sql.hasVolume(guest.volumeId)).toBe(false);
  expect(sql.hasVolume(replacement.volumeId)).toBe(true);
  expect([...bucket.objects.keys()].sort()).toEqual(otherObjects.sort());
  await expect(
    page.getByRole("button", { name: "Hardware for Store" }),
  ).toBeVisible();
});
