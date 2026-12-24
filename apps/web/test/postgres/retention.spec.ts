import { expect } from "@playwright/test";
import { test } from "../console/fixture";
import { provision } from "./restore-fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresRetention",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("quota suspension fences a busy database and retains its committed data", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  const {
    client,
    command,
    sql,
    guest,
    dialog,
    hardware,
    click,
    password,
    refresh,
  } = await provision(page, db, host, origin);
  await click("Create snapshot");
  await expect(dialog.getByText("Snapshot · Verified")).toBeVisible({
    timeout: 30_000,
  });
  const objects = [...sql.bucket!.objects.keys()];
  const backup = (await (await command({ action: "read" })).json()).backups
    .points[0].id;
  expect(objects.length).toBeGreaterThan(0);
  const ended = new Promise<void>((resolve) => client.once("end", resolve));
  await client.query("BEGIN");
  await client.query("INSERT INTO records VALUES (2)");
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect(dialog.getByRole("status")).toContainText(
    "Compute allowance exhausted",
    { timeout: 15_000 },
  );
  await ended;
  expect(host.workload.vms.has(guest.executionId)).toBe(false);
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByRole("status")).toContainText(
    "Compute allowance exhausted",
  );
  await expect(
    dialog.getByRole("button", { name: "Request start" }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("link", { name: "View allowance" }),
  ).toBeVisible();
  await click("Keep database stopped");
  await expect(dialog.getByRole("status")).toContainText(
    "Database stopped manually",
  );
  expect(await sql.denied("private", password)).toBe(true);

  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="includedMilliCuMs"+3600000000
    WHERE "ownerId"='user_capacity'`);
  await refresh();
  expect(await sql.denied("private", password)).toBe(true);
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 20_000,
  });
  const resumed = await sql.client("private", password);
  expect((await resumed.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await resumed.end();
  const writers = [...host.workload.vms.values()].filter((vm) => vm.postgres);
  expect(writers).toHaveLength(1);
  expect(writers[0]).toMatchObject({
    volumeId: guest.volumeId,
    postgres: { ...guest.postgres, initialize: false },
  });
  expect(objects.every((key) => sql.bucket!.objects.has(key))).toBe(true);

  // This time leave the desired state alone. The coordinator must reopen
  // the retained disk, and a lost start reply must not grant a second writer.
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect(dialog.getByRole("status")).toContainText(
    "Compute allowance exhausted",
    { timeout: 15_000 },
  );
  await refresh();
  sql.loseNextStart();
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000
    WHERE "ownerId"='user_capacity'`);
  await expect(dialog.getByRole("status")).toContainText("Recovery required", {
    timeout: 25_000,
  });
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await click("Inspect");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible();
  const reopened = await sql.client("private", password);
  expect((await reopened.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await reopened.end();
  const restored = [...host.workload.vms.values()].filter((vm) => vm.postgres);
  expect(restored).toHaveLength(1);
  expect(restored[0]).toMatchObject({
    volumeId: guest.volumeId,
    generation: writers[0]!.generation + 1,
    postgres: { initialize: false },
  });

  host.loseReply.add(restored[0]!.executionId);
  await click("Stop database");
  await expect(dialog.getByRole("status")).toContainText("Recovery required");
  await page.reload();
  await hardware.click();
  await click("Inspect");
  await expect(dialog.getByRole("status")).toContainText(
    "Database stopped manually",
  );
  await page.reload();
  await expect(page.getByText("Stopped manually")).toBeVisible();
  await hardware.click();
  await dialog.getByText("Retained data", { exact: true }).click();
  await expect(
    dialog.getByText(guest.volumeId, { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(dialog.getByText(backup, { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("PostgreSQL 18.6", { exact: true }),
  ).toBeVisible();
  expect(await sql.denied("private", password)).toBe(true);
  await refresh();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 20_000,
  });
  const replacement = await sql.client("private", password);
  expect((await replacement.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await replacement.end();
  expect(await sql.recoveredRows(backup, password)).toEqual([1]);

  // Project retirement can happen before the service is retired.
  await click("Stop database");
  await expect(dialog.getByRole("status")).toContainText(
    "Database stopped manually",
  );
  await click("Close dialog");
  await page.getByRole("button", { name: "Manage Records" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await click("Delete project");
  await expect(hardware).toHaveCount(0);
  await page.reload();
  const retired = page.getByRole("region", { name: "Retired projects" });
  await retired.getByRole("button", { name: "Retire Database" }).click();
  await click("Retire service");
  await retired.getByText("Retired services (1)").click();
  await retired.getByText("Retained data", { exact: true }).click();
  const disk = retired.getByRole("group", { name: "Disk " + guest.volumeId });
  await expect(disk.getByRole("button", { name: "Delete data" })).toBeVisible();
  expect(sql.hasVolume(guest.volumeId)).toBe(true);
  expect(objects.every((key) => sql.bucket!.objects.has(key))).toBe(true);
});
