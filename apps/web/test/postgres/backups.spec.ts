import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresBackup",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("an owner keeps an encrypted, recoverable snapshot of committed rows", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  page.setDefaultTimeout(15_000);
  await seed(db, host, 8000);
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000)`,
  );
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Records");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Records" });
  const hardware = project.getByRole("button", {
    name: "Hardware for Database",
  });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await hardware.click();
  await click("Save hardware");
  await hardware.click();
  await click("Request start");
  await click("Provision PostgreSQL");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30000,
  });
  await click("Show password");
  const password = await dialog.getByLabel("Consumer password").inputValue();
  await click("Hide password");
  const sql = host.postgres!;
  const guest = [...host.workload.vms.values()].find((vm) => vm.postgres)!;
  const { projectId, serviceId, environmentId, executionId, requestId } = guest;
  const scope = { environmentId, executionId, requestId };
  const path = `${origin}/api/projects/${projectId}/services/${serviceId}/postgres`;
  const command = (data: object) =>
    page.request.post(path, {
      headers: { Origin: origin },
      data: { ...scope, ...data },
    });
  const bucket = sql.bucket!;
  const backups = dialog.getByText(/^Backups ·/);
  await expect(dialog.getByText("Backups · Verified")).toBeVisible({
    timeout: 30000,
  });
  await backups.click();
  await expect(dialog.getByText("Automatic · Verified")).toBeVisible({
    timeout: 30000,
  });
  const original = [...bucket.objects.keys()];
  const accountBytes = () =>
    [...bucket.objects.values()].reduce(
      (sum, object) => sum + object.length,
      0,
    );
  const firstBytes = accountBytes();
  const reload = async () => {
    await page.reload();
    await hardware.click();
    await backups.click();
  };
  // Model retained storage on a sibling project with just one byte free.
  // Read the resulting charge and denials through the authenticated console.
  const retained = randomUUID();
  await db.query(
    `WITH service AS (
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
      VALUES (501,'Database','database','user_capacity') RETURNING id
  ), prior AS (
    INSERT INTO "ResourceStarts"
      ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan)
    SELECT 'user_capacity',gen_random_uuid(),501,p."productionEnvironmentId",s.id,'database','{}','released',now(),'Free'
    FROM "Projects" p, service s WHERE p.id=501 RETURNING *
  )
  INSERT INTO "PostgresBackups"
    (id,"ownerId","projectId","environmentId","serviceId","requestId","executionId","volumeId",kind,state,
    "createdAt","verifiedAt","expiresAt",bytes,manifest)
  SELECT $1,"ownerId","projectId","environmentId","serviceId","requestId",gen_random_uuid(),gen_random_uuid(),
    'scheduled','verified',1,2,3,$2::bigint,jsonb_build_object('bytes',$2::bigint)
  FROM prior`,
    [retained, 7_999_999_999 - firstBytes],
  );
  const storage = dialog.getByText("Backup storage · 1 byte free");
  await expect(storage).toBeVisible();
  const exactBytes = dialog.getByText(/7,999,999,999 of 8,000,000,000 bytes/);
  await expect(exactBytes).toBeHidden();
  await storage.click();
  await expect(exactBytes).toBeVisible();
  const full = dialog.getByText(/Backup space full/);
  await expect(full).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Create snapshot" }),
  ).toBeDisabled();
  expect(
    (
      await command({ action: "snapshot", submissionId: randomUUID() })
    ).status(),
  ).toBe(409);
  expect([...bucket.objects.keys()]).toEqual(original);

  // One small encrypted object could now fit. Only one request may claim
  // the slot, and the real compressed base must still fail the byte check.
  await db.query(
    `UPDATE "PostgresBackups" SET bytes=$2::bigint,
       manifest=jsonb_build_object('bytes',$2::bigint) WHERE id=$1`,
    [retained, 8_000_000_000 - firstBytes - 1024],
  );
  await expect(full).toHaveCount(0);
  const replies = await Promise.all(
    [randomUUID(), randomUUID()].map((submissionId) =>
      command({ action: "snapshot", submissionId }),
    ),
  );
  expect(replies.map((reply) => reply.status()).sort()).toEqual([200, 409]);
  await expect(full).toBeVisible({ timeout: 30_000 });
  await reload();
  await expect(full).toBeVisible();
  expect([...bucket.objects.keys()]).toEqual(original);
  await db.query(
    `UPDATE "PostgresBackups" SET state='expired', bytes=0 WHERE id=$1`,
    [retained],
  );
  await expect(dialog.getByText(/7,999,999,999 of/)).toHaveCount(0);
  const client = await sql.client("private", password);
  await client.query("CREATE TABLE records (id integer PRIMARY KEY)");
  await client.query("INSERT INTO records VALUES (69)");
  await client.query("BEGIN");
  await client.query("INSERT INTO records VALUES (70)");
  const count = bucket.objects.size;
  expect(count).toBeGreaterThan(0);
  const created = page.waitForResponse(
    (response) =>
      response.url() === path &&
      response.request().postDataJSON().action === "snapshot",
  );
  await click("Create snapshot");
  const response = await created;
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  const verified = dialog.getByText("Snapshot · Verified");
  await expect(verified).toBeVisible({ timeout: 30000 });
  expect(bucket.objects.size).toBeGreaterThan(count);
  await client.query("COMMIT");
  await reload();
  await expect(verified).toBeVisible();
  await expect(dialog.getByText("1 of 1 snapshots")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Create snapshot" }),
  ).toBeDisabled();
  const replay = await command(response.request().postDataJSON());
  expect(await replay.json()).toEqual({ id });
  expect(
    (await command({ action: "verify", backupId: guest.volumeId })).status(),
  ).toBe(404);
  expect(
    (
      await command({ action: "snapshot", submissionId: guest.volumeId })
    ).status(),
  ).toBe(409);
  const other = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(other, origin);
    await other.goto(origin + "/projects");
    await expect(
      other.getByRole("region", { name: "Private project" }),
    ).toBeVisible();
    await expect(other.getByRole("region", { name: "Records" })).toHaveCount(0);
    for (const data of [
      { action: "read" },
      { action: "snapshot", submissionId: guest.volumeId },
      { action: "verify", backupId: id },
    ]) {
      const denied = await other.request.post(path, {
        headers: { Origin: origin },
        data: { ...scope, ...data },
      });
      expect(denied.status()).toBe(404);
      expect((await denied.body()).length).toBe(0);
    }
  } finally {
    host.identity.id = "user_capacity";
    await other.close();
  }
  expect(await sql.recoveredRows(id, password)).toEqual([69]);
  const [pathToChunk, object] = [...bucket.objects].find(
    ([name]) => !original.includes(name),
  )!;
  bucket.objects.delete(pathToChunk);
  const check = () =>
    dialog
      .getByRole("listitem")
      .filter({ hasText: "Snapshot" })
      .getByRole("button", { name: "Check backup" })
      .click();
  await check();
  const unavailable = dialog.getByText("Snapshot · Unavailable");
  await expect(unavailable).toBeVisible({ timeout: 30_000 });
  await reload();
  await expect(unavailable).toBeVisible();
  await expect(dialog.getByText(/Backup check failed/)).toBeVisible();
  await expect(dialog.getByText("Automatic · Verified")).toBeVisible();
  bucket.objects.set(pathToChunk, object);
  await check();
  await expect(verified).toBeVisible({ timeout: 30_000 });
  // A scheduled replacement that fails cannot evict the old base. Even
  // after a successful replacement, a history pin protects the snapshot.
  bucket.failure.put = 507;
  await db.query(
    `UPDATE "PostgresBackups" SET "createdAt"="createdAt"-345600000,
    "expiresAt"="expiresAt"-345600000,"verifiedAt"="verifiedAt"-345600000,pinned=(id=$1)
    WHERE "serviceId"=$2`,
    [id, serviceId],
  );
  await expect(full).toBeVisible({ timeout: 30_000 });
  await reload();
  await expect(full).toBeVisible();
  expect(original.every((name) => bucket.objects.has(name))).toBe(true);
  await expect(verified).toBeVisible();
  bucket.failure.put = 0;
  await db.query(
    `UPDATE "PostgresBackups" SET "createdAt"="createdAt"-120000
    WHERE "serviceId"=$1 AND state='failed' AND kind='scheduled'`,
    [serviceId],
  );
  await expect
    .poll(() => original.some((name) => bucket.objects.has(name)), {
      timeout: 30_000,
    })
    .toBe(false);
  await reload();
  await expect(dialog.getByText("Automatic · Verified")).toBeVisible();
  await expect(verified).toBeVisible();
  await expect(dialog.getByText(/Backup space full/)).toHaveCount(0);
  expect(bucket.objects.has(pathToChunk)).toBe(true);
  const saved = (await (await command({ action: "read" })).json()).backups;
  expect(saved.bytes).toBe(accountBytes());
  expect(saved.points).toHaveLength(2);
  expect(JSON.stringify(saved)).not.toMatch(
    /keyVersion|sha256|manifest|password|endpoint/,
  );
  // The bucket accepts a new base but disconnects before acknowledging it.
  // It must remain charged, unpublished and separate from the old points.
  bucket.failure.losePutReply = true;
  await db.query(
    `UPDATE "PostgresBackups" SET "createdAt"="createdAt"-90000000
      WHERE "serviceId"=$1 AND kind='scheduled'`,
    [serviceId],
  );
  await expect(dialog.getByText(/Backup check failed/)).toBeVisible({
    timeout: 30_000,
  });
  await reload();
  await expect(dialog.getByText(/Backup check failed/)).toBeVisible();
  const afterLoss = (await (await command({ action: "read" })).json()).backups;
  expect(afterLoss.points).toHaveLength(2);
  expect(afterLoss.bytes).toBeGreaterThan(saved.bytes);
  expect(afterLoss.bytes).toBe(accountBytes());
  expect(
    (
      await command({
        action: "verify",
        executionId: randomUUID(),
        backupId: id,
      })
    ).status(),
  ).toBe(404);
  expect(
    (await client.query("SELECT id FROM records ORDER BY id")).rows,
  ).toEqual([{ id: 69 }, { id: 70 }]);
  await client.end();

  // The account fills before the old snapshot's history pin is released.
  // Reclaim it only after checking the newer base again, without a new PUT.
  const scheduled = afterLoss.points.find(
    (point: { kind: string }) => point.kind === "scheduled",
  );
  const siblingBytes = 8_000_000_000 - afterLoss.bytes;
  await db.query(
    `UPDATE "PostgresBackups" SET state='verified', bytes=$2::bigint,
      manifest=jsonb_build_object('bytes',$2::bigint) WHERE id=$1`,
    [retained, siblingBytes],
  );
  await expect(full).toBeVisible();
  expect(bucket.objects.has(pathToChunk)).toBe(true);
  await db.query(`UPDATE "PostgresBackups" SET pinned=false WHERE id=$1`, [id]);
  await expect
    .poll(() => bucket.objects.has(pathToChunk), { timeout: 30_000 })
    .toBe(false);
  await reload();
  await expect(dialog.getByText("Automatic · Verified")).toBeVisible();
  await expect(dialog.getByText("0 of 1 snapshots")).toBeVisible();
  const cleaned = (await (await command({ action: "read" })).json()).backups;
  expect(cleaned.points).toHaveLength(1);
  expect(cleaned.points[0].id).toBe(scheduled.id);
  expect(cleaned.points[0].verifiedAt).toBeGreaterThan(scheduled.verifiedAt);
  expect(cleaned.bytes).toBe(siblingBytes + accountBytes());
  expect(cleaned.bytes).toBeLessThan(8_000_000_000);
});
