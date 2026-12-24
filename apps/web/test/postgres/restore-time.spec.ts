import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { provision } from "./restore-fixture";
import { test } from "../console/fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresRestoreTime",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("restore stops at the exact selected UTC time", async ({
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
    password,
    command,
    backups,
    refresh,
  } = await provision(page, db, host, origin);
  await client.query("SELECT pg_sleep(0.03)");
  const { rows } = await client.query("SELECT clock_timestamp() AS instant");
  const instant = (rows[0].instant as Date).toISOString();
  await client.query("INSERT INTO records VALUES (2)");
  await client.end();
  const time = dialog.getByLabel("Recovery time (UTC)");
  await expect
    .poll(async () => Date.parse((await time.getAttribute("max"))! + "Z"), {
      timeout: 30_000,
    })
    .toBeGreaterThan(Date.parse(instant));
  const outside = Date.parse(instant) + 86400000;
  await time.fill(new Date(outside).toISOString().slice(0, -1));
  await expect(
    dialog.getByRole("button", { name: "Restore to time" }),
  ).toBeDisabled();
  expect(
    (
      await command({
        action: "restore-time",
        instant: outside,
        submissionId: randomUUID(),
      })
    ).status(),
  ).toBe(409);
  const confirm = dialog.getByRole("button", { name: "Confirm restore" });
  await time.fill(instant.slice(0, -1));
  await click("Restore to time");
  await expect(confirm).toBeVisible();
  await click("Latest");
  await expect(confirm).toHaveCount(0);
  await click("Restore to time");
  await expect(confirm).toBeVisible();
  await time.fill(instant.slice(0, -1));
  await expect(confirm).toHaveCount(0);
  await time.clear();
  await expect(
    dialog.getByRole("button", { name: "Restore to time" }),
  ).toBeDisabled();

  const restore = async () => {
    await time.fill(instant.slice(0, -1));
    await click("Restore to time");
    await click("Confirm restore");
  };
  // Another retained disk makes two 1 GB copies exceed the Free allowance.
  const hold = randomUUID();
  await db.query(
    `INSERT INTO "NodeOccupancy" (id,"ownerId","nodeId","dataBytes") VALUES ($1,$2,$3,1)`,
    [hold, guest.ownerId, guest.nodeId],
  );
  await restore();
  await expect(dialog.getByText(/Restore paused/)).toBeVisible({
    timeout: 30_000,
  });
  expect(host.workload.vms.has(guest.executionId)).toBe(true);
  const source = await sql.client("private", password);
  expect(
    (await source.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }, { id: 2 }]);
  await source.end();
  await db.query(`DELETE FROM "NodeOccupancy" WHERE id=$1`, [hold]);
  await refresh();
  host.loseReply.add(guest.executionId);
  sql.loseNextStart();
  await restore();
  await expect(
    dialog.getByText(/Waiting for the database to stop/),
  ).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => host.workload.vms.size).toBe(0);
  await page.reload();
  await hardware.click();
  await click("Inspect");
  await expect(dialog.getByText(/Verifying restored database/)).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => host.workload.vms.size, { timeout: 30_000 }).toBe(1);
  const target = [...host.workload.vms.values()][0]!;
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  // A signed running receipt alone cannot publish a target after the
  // independent authority stops recognizing its consumer envelope.
  const identity = `@postgres/${guest.volumeId}/consumer`;
  const change = await custody!.query(
    'UPDATE "SecretAuthority" SET "keyVersion"=2 WHERE name=$1 RETURNING id',
    [identity],
  );
  expect(change.rows).toHaveLength(1);
  const inspection = page.waitForResponse((reply) =>
    reply.url().includes("project.checkExecution"),
  );
  await click("Inspect");
  await (await inspection).finished();
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Verifying restored database/)).toBeVisible();
  expect(await sql.denied("private", password)).toBe(true);
  await custody!.query(
    'UPDATE "SecretAuthority" SET "keyVersion"=1 WHERE name=$1',
    [identity],
  );
  await click("Inspect");
  await expect(dialog.getByText("Restored to " + instant)).toBeVisible({
    timeout: 30_000,
  });
  expect([...host.workload.vms.keys()]).toEqual([target.executionId]);
  const usage = await page.request.get(origin + "/api/trpc/account.plan");
  const charged = 250 * host.workload.durations.get(guest.executionId)!;
  expect(charged).toBeGreaterThan(0);
  expect((await usage.json()).result.data.json.usedCuHours).toBe(
    charged / 3600000000,
  );
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("Restored to " + instant)).toBeVisible();
  const restored = await sql.client("private", password);
  expect(
    (await restored.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }]);
  await restored.end();
  // Another restore must count the now-detached original disk.
  await expect(dialog.getByText("Backups · Verified")).toBeVisible({
    timeout: 30000,
  });
  await backups.click();
  await click("Restore backup");
  await click("Confirm restore");
  await expect(dialog.getByText(/Restore paused/)).toBeVisible({
    timeout: 30000,
  });
  expect([...host.workload.vms.keys()]).toEqual([target.executionId]);
  expect(host.workload.vms.has(guest.executionId)).toBe(false);
});
