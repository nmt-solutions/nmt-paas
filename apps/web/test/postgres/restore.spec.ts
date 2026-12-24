import { expect } from "@playwright/test";
import { provision } from "./restore-fixture";
import { test } from "../console/fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresRestore",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("a verified snapshot replaces the writer on a distinct volume with current access", async ({
  page,
  consoleApp: { db, host, origin, custody },
}) => {
  const {
    client,
    sql,
    guest,
    click,
    hardware,
    dialog,
    command,
    executionId,
    password,
    backups,
    refresh,
  } = await provision(page, db, host, origin);
  await click("Create snapshot");
  const snapshot = dialog
    .getByRole("listitem")
    .filter({ hasText: "Snapshot · Verified" });
  await expect(snapshot).toBeVisible({ timeout: 30_000 });
  await client.query("INSERT INTO records VALUES (2)");
  await client.end();
  const restore = async () => {
    await snapshot.getByRole("button", { name: "Restore snapshot" }).click();
    await expect(
      dialog.getByText(/Restore the snapshot requested/),
    ).toBeFocused();
    await click("Confirm restore");
  };
  await sql.withdrawRecoveryKey();
  await restore();
  await expect(
    dialog.getByText(/Restore failed. Recovery key unavailable/),
  ).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await hardware.click();
  await expect(
    dialog.getByText(/Restore failed. Recovery key unavailable/),
  ).toBeVisible();
  const live = await sql.client("private", password);
  expect((await live.query("SELECT id FROM records ORDER BY id")).rows).toEqual(
    [{ id: 1 }, { id: 2 }],
  );
  await live.end();
  await click("Stop database");
  await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  await sql.rotateRecoveryKey(guest);
  await refresh();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 20000,
  });
  await backups.click();
  await restore();
  await expect(dialog.getByText(/Snapshot restored/)).toBeVisible({
    timeout: 45_000,
  });
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Snapshot restored/)).toBeVisible();
  const writers = [...host.workload.vms.values()].filter((vm) => vm.postgres);
  expect(writers).toHaveLength(1);
  expect(writers[0]!.volumeId).not.toBe(guest.volumeId);
  expect(writers[0]!.executionId).not.toBe(executionId);
  expect((await command({ action: "read" })).status()).toBe(404);
  const restored = await sql.client("private", password);
  expect(
    (await restored.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }]);
  await restored.end();
  expect(await sql.denied("external", password)).toBe(true);
  // Waking must reuse the restored disk and the current credential. It must
  // neither replay the archive nor return to the detached source.
  await sql.advanceIdle(305);
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
    { timeout: 15_000 },
  );
  await refresh();
  const awake = await sql.client("private", password);
  expect(
    (await awake.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }]);
  await awake.end();
  const active = [...host.workload.vms.values()].filter((vm) => vm.postgres);
  expect(active).toHaveLength(1);
  expect(active[0]!.volumeId).toBe(writers[0]!.volumeId);
  expect(active[0]!.executionId).not.toBe(writers[0]!.executionId);
  expect(active[0]!.postgres!.initialize).toBe(false);
  await custody!.query(
    'UPDATE "SecretAuthority" SET "revokedAt"=statement_timestamp(), ciphertext=NULL WHERE name=$1',
    [`@postgres/${guest.volumeId}/consumer`],
  );
  expect(await sql.denied("private", password)).toBe(true);
});
