import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(240_000);
test.use({
  integrations: "postgresHistory",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("an owner can verify named times on either side of a committed marker", async ({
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
  const bucket = sql.bucket!;
  const guest = [...host.workload.vms.values()].find((vm) => vm.postgres)!;
  const { projectId, serviceId, environmentId, executionId, requestId } = guest;
  const scope = { environmentId, executionId, requestId };
  const path = `${origin}/api/projects/${projectId}/services/${serviceId}/postgres`;
  const command = (data: object) =>
    page.request.post(path, {
      headers: { Origin: origin },
      data: { ...scope, ...data },
    });

  const backups = dialog.getByText(/^Backups ·/);
  await expect(dialog.getByText("Backups · Verified")).toBeVisible({
    timeout: 30000,
  });
  await backups.click();
  const original = [...bucket.objects.keys()];

  const retention = dialog.getByLabel("History days");
  await expect(
    dialog.getByText("Up to 6 hours or 1 GB of changes"),
  ).toBeVisible();
  await expect(retention).toHaveCount(0);
  const configure = (days: number, version = 0) =>
    command({ action: "history", days, version });
  expect((await configure(1)).status()).toBe(400);
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
  );
  await expect(retention).toHaveValue("1");
  expect((await configure(8)).status()).toBe(400);
  await retention.fill("7");
  await click("Save history");
  await expect(dialog.getByText("Up to 7 days")).toBeVisible();
  await page.reload();
  await hardware.click();
  await backups.click();
  await expect(retention).toHaveValue("7");
  expect((await configure(1)).status()).toBe(409);
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Pro' WHERE "ownerId"='user_capacity'`,
  );
  await expect(retention).toHaveAttribute("max", "30");
  expect((await configure(31, 1)).status()).toBe(400);
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"='user_capacity'`,
  );
  await expect(retention).toHaveCount(0);
  const client = await sql.client("private", password);
  await client.query("CREATE TABLE records (id integer PRIMARY KEY)");
  await client.query("INSERT INTO records VALUES (1)");
  const timestamp = async () => {
    await client.query("SELECT pg_sleep(0.03)");
    const { rows } = await client.query("SELECT clock_timestamp() AS instant");
    return (rows[0].instant as Date).toISOString();
  };
  const before = await timestamp();
  await client.query("INSERT INTO records VALUES (2)");
  const after = await timestamp();
  await client.query("INSERT INTO records VALUES (3)");
  await client.end();

  const time = dialog.getByLabel("Recovery time (UTC)");
  await expect(time).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => Date.parse((await time.getAttribute("max"))! + "Z"), {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(Date.parse(after));
  for (const [instant, expected] of [
    [before, [1]],
    [after, [1, 2]],
  ] as const) {
    await time.fill(instant.slice(0, -1));
    await click("Check time");
    await expect(dialog.getByText("Verified · " + instant)).toBeVisible({
      timeout: 30_000,
    });
    expect(await sql.recoveredRows(Date.parse(instant), password)).toEqual(
      expected,
    );
  }
  const reload = async () => {
    await page.reload();
    await hardware.click();
    await backups.click();
  };
  const latest = async () =>
    Date.parse((await time.getAttribute("max"))! + "Z");
  const check = (instant: number) => command({ action: "check-time", instant });
  const last = await latest();
  await expect.poll(latest, { timeout: 30_000 }).toBeGreaterThan(last);
  bucket.failure.put = 507;
  const paused = dialog.getByText(/History paused/);
  await expect(paused).toBeVisible({ timeout: 30_000 });
  const end = await latest();
  await backups.click();
  await expect(backups).toHaveText("Backups · Needs attention");
  await reload();
  await expect(paused).toBeVisible();
  expect(await latest()).toBe(end);
  expect((await check(end + 1)).status()).toBe(409);
  expect(
    (
      await command({
        action: "check-time",
        instant: end,
        executionId: randomUUID(),
      })
    ).status(),
  ).toBe(404);
  const foreign = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(foreign, origin);
    const denied = await foreign.request.post(path, {
      headers: { Origin: origin },
      data: { ...scope, action: "check-time", instant: end },
    });
    expect(denied.status()).toBe(404);
    expect((await denied.body()).length).toBe(0);
  } finally {
    host.identity.id = "user_capacity";
    await foreign.close();
  }
  const saved = (await (await command({ action: "read" })).json()).backups;
  expect(saved.bytes).toBe(
    [...bucket.objects.values()].reduce(
      (sum, object) => sum + object.length,
      0,
    ),
  );
  expect(saved.bytes).toBeGreaterThan(saved.points[0].bytes);
  expect(JSON.stringify(saved)).not.toMatch(
    /manifest|keyVersion|sha256|systemId|timeline|password/,
  );
  // Remove the last closed WAL segment from the isolated object store.
  const tail = [...bucket.objects.keys()].at(-1)!;
  expect(original.includes(tail)).toBe(false);
  bucket.objects.delete(tail);
  await click("Latest");
  await click("Check time");
  await expect.poll(latest, { timeout: 30_000 }).toBeLessThan(end);
  await reload();
  await expect(dialog.getByText(/Gap in history/)).toBeVisible();
  expect((await check(end)).status()).toBe(409);
  expect(await sql.recoveredRows(Date.parse(after), password)).toEqual([1, 2]);
  bucket.objects.delete(original[0]!);
  await click("Earliest");
  await click("Check time");
  await expect(dialog.getByText("No verified times yet.")).toBeVisible({
    timeout: 30_000,
  });
  await reload();
  await expect(time).toHaveCount(0);
  expect((await check(Date.parse(after))).status()).toBe(409);
  // Only an independent replacement may restart history. Expiry alone
  // cannot release the missing base or its remaining prerequisite WAL.
  await db.query(
    `UPDATE "PostgresBackups" SET "createdAt"="createdAt"-345600000,"expiresAt"="expiresAt"-345600000
    WHERE "serviceId"=$1 AND kind='scheduled'`,
    [serviceId],
  );
  const oldWal = [...bucket.objects.keys()].filter(
    (key) => !original.includes(key),
  );
  expect(oldWal.length).toBeGreaterThan(0);
  bucket.failure.delete = 503;
  bucket.failure.put = 0;
  await expect(time).toBeVisible({ timeout: 45_000 });
  const nextStart = Date.parse((await time.getAttribute("min"))! + "Z");
  expect(nextStart).toBeGreaterThan(end);
  expect((await check(end)).status()).toBe(409);
  expect(oldWal.every((key) => bucket.objects.has(key))).toBe(true);
  const held = (await (await command({ action: "read" })).json()).backups;
  expect(held.bytes).toBeGreaterThan(saved.bytes);
  bucket.failure.delete = 0;
  await expect
    .poll(() => oldWal.some((key) => bucket.objects.has(key)), {
      timeout: 30_000,
    })
    .toBe(false);
  await reload();
  await expect(dialog.getByText("Automatic · Unavailable")).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(dialog.getByText("Automatic · Verified")).toBeVisible();
  await expect(time).toBeVisible();
  expect(await sql.recoveredRows(nextStart, password)).toEqual([1, 2, 3]);
  const lastVerified = await latest();
  const retainedBytes = (await (await command({ action: "read" })).json())
    .backups.bytes;
  bucket.failure.losePutReply = true;
  await expect(dialog.getByText(/History archive delayed/)).toBeVisible({
    timeout: 30_000,
  });
  const uncertain = (await (await command({ action: "read" })).json()).backups;
  expect(uncertain.bytes).toBeGreaterThan(retainedBytes);
  expect(uncertain.history.range.through).toBeGreaterThanOrEqual(lastVerified);
  expect(uncertain.bytes).toBe(
    [...bucket.objects.values()].reduce((sum, data) => sum + data.length, 0),
  );
  await sql.withdrawRecoveryKey();
  await expect(dialog.getByText(/Recovery key unavailable/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(backups).toHaveText("Backups · Needs attention");
  await reload();
  await expect(time).toHaveCount(0);
  expect((await check(nextStart)).status()).toBe(409);
  expect(
    (await (await command({ action: "read" })).json()).backups.bytes,
  ).toBeGreaterThanOrEqual(uncertain.bytes);
  const live = await sql.client("private", password);
  expect((await live.query("SELECT id FROM records ORDER BY id")).rows).toEqual(
    [{ id: 1 }, { id: 2 }, { id: 3 }],
  );
  await live.end();
});
