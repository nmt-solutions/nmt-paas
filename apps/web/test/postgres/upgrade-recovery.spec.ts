import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { test, openConsole } from "../console/fixture";
import { provision } from "./restore-fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresUpgradeRecovery",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("an interrupted engine change recovers only the original writer and its latest commits", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  const {
    client,
    sql,
    guest,
    command,
    click,
    dialog,
    password,
    hardware,
    scope,
    path,
    refresh,
  } = await provision(page, db, host, origin, "18.4");
  const view = await (await command({ action: "read" })).json();
  const { upgrade } = view;
  const input = {
    action: "upgrade",
    upgrade,
    backupId: view.backups.points[0].id,
    submissionId: randomUUID(),
  };
  const foreign = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(foreign, origin);
    const response = await foreign.request.post(path, {
      headers: { Origin: origin },
      data: { ...scope, ...input },
    });
    expect(response.status()).toBe(404);
    expect((await response.body()).length).toBe(0);
  } finally {
    host.identity.id = "user_capacity";
    await foreign.close();
  }
  expect((await command({ ...input, volumeId: randomUUID() })).status()).toBe(
    400,
  );
  expect(
    (await command({ ...input, executionId: randomUUID() })).status(),
  ).toBe(404);
  expect((await command({ ...input, backupId: randomUUID() })).status()).toBe(
    404,
  );
  for (const to of [
    { ...upgrade.to, version: "18.5" },
    { ...upgrade.to, image: upgrade.from.image },
  ]) {
    expect(
      (await command({ ...input, upgrade: { ...upgrade, to } })).status(),
    ).toBe(404);
  }
  const confirm = async () => {
    await click("Upgrade to 18.6");
    await click("Confirm upgrade");
  };
  const point = view.backups.points[0];
  const accountForBackup = (bytes: number) =>
    db.query(
      `UPDATE "PostgresBackups" SET bytes=$2::bigint,
        manifest=jsonb_set(manifest,'{bytes}',to_jsonb($2::bigint)) WHERE id=$1`,
      [point.id, bytes],
    );
  await accountForBackup(view.backups.limit);
  expect((await command(input)).status()).toBe(409);
  await expect(
    dialog.getByRole("button", { name: "Upgrade to 18.6" }),
  ).toHaveCount(0);
  await accountForBackup(view.backups.limit - 1);
  expect((await command(input)).status()).toBe(409);
  expect((await client.query("SELECT id FROM records")).rows).toEqual([
    { id: 1 },
  ]);
  await accountForBackup(point.bytes);
  const hold = randomUUID();
  await db.query(
    'INSERT INTO "NodeOccupancy" (id,"ownerId","nodeId","dataBytes") VALUES ($1,$2,$3,1)',
    [hold, guest.ownerId, guest.nodeId],
  );
  await confirm();
  await expect(dialog.getByText(/Upgrade paused/)).toBeVisible({
    timeout: 30_000,
  });
  await client.query("INSERT INTO records VALUES (2)");
  await db.query('DELETE FROM "NodeOccupancy" WHERE id=$1', [hold]);
  await client.query("CREATE UNLOGGED TABLE draft AS SELECT 42 AS value");
  await confirm();
  await expect(
    dialog.getByText(/Upgrade failed. Convert unlogged tables/),
  ).toBeVisible({ timeout: 15_000 });
  expect((await client.query("SELECT value FROM draft")).rows).toEqual([
    { value: 42 },
  ]);
  await client.query("DROP TABLE draft");
  await client.end();
  sql.bucket!.failure.put = 503;
  await confirm();
  await expect(
    dialog.getByText(/Upgrade failed. Check backup access/),
  ).toBeVisible({ timeout: 30_000 });
  sql.bucket!.failure.put = 0;
  expect([...host.workload.vms.keys()]).toEqual([guest.executionId]);
  const retained = await sql.client("private", password);
  await retained.query("INSERT INTO records VALUES (3)");
  await retained.end();
  await refresh();
  host.loseReply.add(guest.executionId);
  await confirm();
  await expect(dialog.getByText(/Recovery required/)).toBeVisible({
    timeout: 40_000,
  });
  expect(host.workload.vms.size).toBe(0);
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(
    dialog.getByText(/Waiting for the previous engine to stop/),
  ).toBeVisible();
  sql.bucket!.failure.get = 503;
  await click("Inspect");
  await expect(dialog.getByText(/Verifying the new engine/)).toBeVisible({
    timeout: 30_000,
  });
  await click("Inspect");
  await expect(dialog.getByText(/Upgrade interrupted/)).toBeVisible();
  expect(host.workload.vms.size).toBe(0);
  sql.bucket!.failure.get = 0;
  await page.reload();
  await hardware.click();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.4 running")).toBeVisible({
    timeout: 30_000,
  });
  await page.reload();
  await hardware.click();
  await expect(
    dialog.getByText("Upgrade interrupted. Original database recovered."),
  ).toBeVisible();
  expect(host.workload.vms.size).toBe(1);
  const writer = [...host.workload.vms.values()][0]!;
  expect(writer.volumeId).toBe(guest.volumeId);
  expect(writer.executionId).not.toBe(guest.executionId);
  expect(writer.postgres!.image).toBe(guest.postgres!.image);
  expect(writer.postgres!.initialize).toBe(false);
  expect((await command(input)).status()).toBe(404);
  const recovered = await sql.client("private", password);
  expect((await recovered.query("SHOW server_version_num")).rows).toEqual([
    { server_version_num: "180004" },
  ]);
  expect(
    (await recovered.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  await sql.withdrawRecoveryKey();
  await confirm();
  await expect(
    dialog.getByText(/Upgrade failed. Recovery key unavailable/),
  ).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await hardware.click();
  await expect(
    dialog.getByText(/Upgrade failed. Recovery key unavailable/),
  ).toBeVisible();
  await recovered.query("INSERT INTO records VALUES (4)");
  expect([...host.workload.vms.keys()]).toEqual([writer.executionId]);
  await recovered.end();
});
