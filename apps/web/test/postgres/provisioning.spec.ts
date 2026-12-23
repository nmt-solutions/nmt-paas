import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(180_000);
test.use({
  integrations: "postgres",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("an owner provisions a private database without an application and keeps data across a restart", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host, 8000);
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000)`,
  );
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Ledger");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Ledger" });
  await expect(project.getByRole("group")).toHaveCount(1, { timeout: 15000 });
  const hardware = project.getByRole("button", {
    name: "Hardware for Database",
  });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click({ timeout: 15000 });
  await hardware.click();
  await click("Save hardware");
  await hardware.click();
  await click("Request start");
  host.workload.failure = "lost-start";
  await click("Provision PostgreSQL");
  await expect(dialog.getByText(/Recovery required/)).toBeVisible({
    timeout: 30000,
  });
  await page.reload();
  await hardware.click();
  await expect(
    dialog.getByRole("button", { name: "Show password" }),
  ).toHaveCount(0);
  await click("Inspect");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30000,
  });
  const postgres = host.postgres!;
  const first = [...host.workload.vms.values()].find((item) => item.postgres)!;
  await expect(
    dialog.getByText(`${first.serviceId}.postgres.internal:5432`),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Inspect" })).toHaveCount(0);
  async function password() {
    await click("Show password");
    const value = await dialog.getByLabel("Consumer password").inputValue();
    await click("Hide password");
    return value;
  }
  const secret = await password();
  const sql = await postgres.client("private", secret);
  await sql.query("CREATE TABLE ledger(id integer PRIMARY KEY)");
  await sql.query("INSERT INTO ledger VALUES (65)");
  await expect(sql.query("CREATE ROLE other")).rejects.toMatchObject({
    code: "42501",
  });
  await expect(sql.query("SELECT * FROM pg_authid")).rejects.toMatchObject({
    code: "42501",
  });
  await expect(
    sql.query("SELECT * FROM nmt_control.identity"),
  ).rejects.toMatchObject({ code: "42501" });
  await sql.end();
  expect(await postgres.denied("private", secret, false)).toBe(true);
  expect(await postgres.denied("external", secret)).toBe(true);
  await dialog.getByText("External access off").click();
  await dialog.getByLabel("Allowed IP addresses").fill("127.0.0.1");
  await click("Enable external access");
  await expect(
    dialog.getByText(`${first.serviceId}.sql.example.invalid:5432`),
  ).toBeVisible();
  const live = await postgres.client("external", secret);
  const stopped = new Promise<void>((resolve) => live.once("end", resolve));
  expect(await postgres.denied("private", "unrelated")).toBe(true);
  await page.reload();
  await expect(project.getByText("PostgreSQL 18.6 running")).toBeVisible();
  await hardware.click();
  await click("Stop database");
  await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  await stopped;
  expect(await postgres.denied("private", secret)).toBe(true);

  async function expectBlockedRestart() {
    await click("Request start");
    await click("Start database");
    await expect(dialog.getByText(/Recovery required/)).toBeVisible({
      timeout: 15000,
    });
    await expect(
      dialog.getByRole("button", { name: "Show password" }),
    ).toHaveCount(0);
    expect(await postgres.denied("private", secret)).toBe(true);
    await click("Stop database");
    await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  }

  // Keep both test listeners on loopback, including the misconfigured case.
  await postgres.setConsumerNetwork("127.0.0.0/24");
  await expectBlockedRestart();
  await postgres.setConsumerNetwork("127.0.0.1/32");

  // A retained marker cannot prove that new tables will get storage guards.
  await postgres.setEventTriggers(false);
  await expectBlockedRestart();
  await postgres.setEventTriggers(true);

  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30000,
  });
  const again = await postgres.client("private", secret);
  expect((await again.query("SELECT * FROM ledger")).rows).toEqual([
    { id: 65 },
  ]);
  const retained = await again.query(
    "SELECT pg_total_relation_size('ledger') AS bytes",
  );
  await again.end();
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog.getByText(/Data usage/).click();
  await expect(dialog.getByText("Stored data and indexes")).toBeVisible();
  await expect(
    dialog.getByText(
      `${Number(retained.rows[0].bytes).toLocaleString("en-US")} of 1,000,000,000 bytes`,
    ),
  ).toBeVisible();
  await dialog.getByText(/Data usage/).click();
  await expect(dialog.getByText("External access off")).toBeVisible();
  expect(await postgres.denied("external", secret)).toBe(true);
  await dialog.getByText("External access off").click();
  const allow = dialog.getByLabel("Allowed IP addresses");
  await allow.fill("0.0.0.0/0");
  await click("Enable external access");
  await expect(dialog.getByRole("alert")).toContainText("Enter");
  await allow.fill("127.0.0.2");
  await expect(
    dialog.getByRole("button", { name: "Enable external access" }),
  ).toBeInViewport();
  await click("Enable external access");
  await expect(dialog.getByText("External access on")).toBeVisible();
  expect(await postgres.denied("external", secret)).toBe(true);
  await allow.fill("127.0.0.1, ::1");
  await click("Update addresses");
  await expect(
    dialog.getByText("127.0.0.1, ::1", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("External access on")).toBeVisible();
  expect(await postgres.denied("external", secret, false)).toBe(true);
  expect(await postgres.denied("external", "unrelated")).toBe(true);
  const external = await postgres.client("external", secret);
  expect((await external.query("SELECT id FROM ledger")).rows).toEqual([
    { id: 65 },
  ]);
  const ended = new Promise<void>((resolve) => external.once("end", resolve));
  await dialog.getByText("External access on").click();
  await click("Disable external access");
  await expect(dialog.getByText("External access off")).toBeVisible();
  await ended;
  expect(await postgres.denied("external", secret)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("External access off")).toBeVisible();
  const guest = [...host.workload.vms.values()].find((item) => item.postgres)!;
  const { projectId, serviceId, environmentId, requestId, executionId } = guest;
  expect(guest.postgres?.image).toBe(
    "sha256:f1ea2a1a4fb7b68d4836be1fdcb8a6466a89b072158bf9d97663600538c294c5",
  );
  const path = `${origin}/api/projects/${projectId}/services/${serviceId}/postgres`;
  const scope = { environmentId, requestId, executionId };
  // Ordinary PostgreSQL approval alone does not approve private backups.
  await expect(dialog.getByText(/^Backups ·/)).toHaveCount(0);
  const snapshot = await page.request.post(path, {
    headers: { Origin: origin },
    data: { ...scope, action: "snapshot", submissionId: guest.volumeId },
  });
  expect(snapshot.status()).toBe(404);
  expect(guest.volumeId).toBe(first.volumeId);
  expect(guest.executionId).not.toBe(first.executionId);
  for (const target of [
    { ...scope, environmentId: first.volumeId },
    { ...scope, requestId: first.requestId, executionId: first.executionId },
  ]) {
    const response = await page.request.post(path, {
      headers: { Origin: origin },
      data: { ...target, action: "password" },
    });
    expect(response.status()).toBe(404);
    expect((await response.body()).length).toBe(0);
  }
  const stale = await page.request.post(path, {
    headers: { Origin: origin },
    data: { ...scope, action: "enable", version: 1, addresses: ["127.0.0.1"] },
  });
  expect(stale.status()).toBe(409);
  expect(await postgres.denied("external", secret)).toBe(true);
  const forbidden = await page.request.post(path, {
    headers: { Origin: origin },
    data: { ...scope, action: "password", role: "admin" },
  });
  expect(forbidden.status()).toBe(400);
  const other = await browser.newPage();
  try {
    host.identity.id = "user_other";
    await openConsole(other, origin);
    await other.goto(origin + "/projects");
    await expect(
      other.getByRole("region", { name: "Private project" }),
    ).toBeVisible();
    await expect(other.getByRole("region", { name: "Ledger" })).toHaveCount(0);
    for (const data of [
      { ...scope, action: "read" },
      { ...scope, action: "password" },
      { ...scope, action: "enable", version: 3, addresses: ["127.0.0.1"] },
    ]) {
      const denied = await other.request.post(path, {
        headers: { Origin: origin },
        data,
      });
      expect(denied.status()).toBe(404);
      expect((await denied.body()).length).toBe(0);
    }
  } finally {
    host.identity.id = "user_capacity";
    await other.close();
  }
  expect(await postgres.denied("unrelated", secret)).toBe(true);
  // Attach a disposable sibling only after proving standalone SQL.
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
    VALUES ($1,$2,'Reports','backend','user_capacity')`,
    [postgres.sourceId, projectId],
  );
  await page.reload();
  await project
    .getByRole("button", { name: "Connections for Reports" })
    .click();
  expect(await postgres.denied("service", secret)).toBe(true);
  await click("Allow Database");
  await expect(
    dialog.getByRole("button", { name: "Revoke Database" }),
  ).toBeEnabled();
  const sibling = await postgres.client("service", secret);
  expect((await sibling.query("SELECT * FROM ledger")).rows).toEqual([
    { id: 65 },
  ]);
  const disconnected = new Promise<void>((resolve) =>
    sibling.once("end", resolve),
  );
  await click("Revoke Database");
  await disconnected;
  expect(await postgres.denied("service", secret)).toBe(true);
  await click("Close dialog");
  const inventory = await page.request.get(
    path.replace(/postgres$/, "secrets"),
  );
  expect((await inventory.json()).items).toEqual([]);
  // A damaged application restore cannot keep serving with the old
  // password, even though PostgreSQL itself still accepts that login.
  const connected = await postgres.client("private", secret);
  const closed = new Promise<void>((resolve) => connected.once("end", resolve));
  await db.query(
    `UPDATE "ServiceSecretVersions" SET ciphertext='damaged'
    WHERE "secretId" IN (SELECT id FROM "ServiceSecrets"
      WHERE "serviceId"=$1 AND name LIKE '@postgres/%/consumer')`,
    [serviceId],
  );
  const unavailable = await page.request.post(path, {
    headers: { Origin: origin },
    data: { ...scope, action: "password" },
  });
  expect(unavailable.status()).toBe(404);
  expect(await postgres.denied("private", secret)).toBe(true);
  await closed;
  host.loseReply.add(executionId);
  await project.getByRole("button", { name: "Retire Database" }).click();
  await click("Retire service");
  await expect(project).toContainText("Stop unconfirmed");
  await page.reload();
  await expect(project).toContainText("Hardware remains held");
  expect(await postgres.denied("private", secret)).toBe(true);
  const retired = await page.request.post(path, {
    headers: { Origin: origin },
    data: { ...scope, action: "password" },
  });
  expect(retired.status()).toBe(404);
  await project
    .getByRole("button", { name: "Retry cleanup for Database" })
    .click();
  await project.getByText("Retired services", { exact: false }).click();
  await expect(project.getByText("Cleanup complete")).toBeVisible();
});
