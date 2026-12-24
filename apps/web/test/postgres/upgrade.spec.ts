import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { test } from "../console/fixture";
import { provision } from "./restore-fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresUpgrade",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("the owner upgrades the retained database with every committed row", async ({
  page,
  consoleApp: { db, host, origin, custody },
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
    path,
    refresh,
  } = await provision(page, db, host, origin, "18.4");
  expect((await client.query("SHOW server_version_num")).rows).toEqual([
    { server_version_num: "180004" },
  ]);
  await click("Upgrade to 18.6");
  await expect(
    dialog.getByText(/Upgrade PostgreSQL 18.4 to 18.6/),
  ).toBeFocused();
  await dialog.getByText("Engine images").click();
  await expect(dialog.getByText(guest.postgres!.image)).toBeVisible();
  await click("Cancel");
  await click("Upgrade to 18.6");
  // An older verified backup predates the table. Commit after opening
  // the confirmation and also leave an uncommitted transaction behind.
  await client.query("INSERT INTO records VALUES (2)");
  await client.query("BEGIN; INSERT INTO records VALUES (3)");
  const closed = new Promise<void>((resolve) => client.once("end", resolve));
  await refresh();
  sql.loseNextStart();
  const response = page.waitForResponse(
    (reply) =>
      reply.url() === path &&
      reply.request().postDataJSON().action === "upgrade",
  );
  await click("Confirm upgrade");
  const accepted = await response;
  expect(accepted.status()).toBe(200);
  const submission = accepted.request().postDataJSON();
  const [retry, competitor, snapshot] = await Promise.all([
    command(submission),
    command({ ...submission, submissionId: randomUUID() }),
    command({ action: "snapshot", submissionId: randomUUID() }),
  ]);
  expect(retry.status()).toBe(200);
  expect(competitor.status()).toBe(409);
  expect(snapshot.status()).toBe(409);
  await expect(dialog.getByText(/Verifying the new engine/)).toBeVisible({
    timeout: 45_000,
  });
  await expect(dialog.getByRole("button", { name: "Inspect" })).toBeEnabled({
    timeout: 30_000,
  });
  await closed;
  expect(await sql.denied("private", password)).toBe(true);

  // A signed start after a lost reply must still agree with independent
  // custody. Simulate a stale application copy until custody is repaired.
  const identity = `@postgres/${guest.volumeId}/consumer`;
  await custody!.query(
    'UPDATE "SecretAuthority" SET "keyVersion"=2 WHERE name=$1',
    [identity],
  );
  const inspection = page.waitForResponse((reply) =>
    reply.url().includes("project.checkExecution"),
  );
  await click("Inspect");
  await (await inspection).finished();
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Verifying the new engine/)).toBeVisible();
  expect(await sql.denied("private", password)).toBe(true);
  await custody!.query(
    'UPDATE "SecretAuthority" SET "keyVersion"=1 WHERE name=$1',
    [identity],
  );
  await click("Inspect");
  await expect(
    dialog.getByText("Upgraded from 18.4 to 18.6. Reconnect to continue."),
  ).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible();
  await expect(dialog.getByText(/Upgraded from 18.4 to 18.6/)).toBeVisible();
  expect(host.workload.vms.size).toBe(1);
  const current = [...host.workload.vms.values()][0]!;
  expect(current.volumeId).not.toBe(guest.volumeId);
  expect(current.postgres!.image).not.toBe(guest.postgres!.image);
  expect(current.storageBytes).toBe(guest.storageBytes);
  expect(current.cpuMillicores).toBe(guest.cpuMillicores);
  expect((await command({ action: "read" })).status()).toBe(404);
  expect((await command(submission)).status()).toBe(404);
  const usage = await page.request.get(origin + "/api/trpc/account.plan");
  const charged = 250 * host.workload.durations.get(guest.executionId)!;
  expect(charged).toBeGreaterThan(0);
  expect((await usage.json()).result.data.json.usedCuHours).toBe(
    charged / 3_600_000_000,
  );
  const upgraded = await sql.client("private", password);
  expect((await upgraded.query("SHOW server_version_num")).rows).toEqual([
    { server_version_num: "180006" },
  ]);
  expect(
    (await upgraded.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }, { id: 2 }]);
  await upgraded.query("INSERT INTO records VALUES (4)");
  await upgraded.end();
  expect(await sql.denied("external", password)).toBe(true);
  await expect(
    dialog.getByRole("button", { name: "Upgrade to 18.6" }),
  ).toHaveCount(0);
  // Once clients can commit on the new engine, even a later restart must
  // keep this disk. The retained source no longer contains all their data.
  await click("Stop database");
  await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  await refresh();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30_000,
  });
  expect(host.workload.vms.size).toBe(1);
  const restarted = [...host.workload.vms.values()][0]!;
  expect(restarted.volumeId).toBe(current.volumeId);
  expect(restarted.postgres!.image).toBe(current.postgres!.image);
  expect(restarted.postgres!.initialize).toBe(false);
  const reopened = await sql.client("private", password);
  expect(
    (await reopened.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 1 }, { id: 2 }, { id: 4 }]);
  await reopened.end();
  await custody!.query(
    'UPDATE "SecretAuthority" SET "revokedAt"=statement_timestamp(), ciphertext=NULL WHERE name=$1',
    [identity],
  );
  expect(await sql.denied("private", password)).toBe(true);
});
