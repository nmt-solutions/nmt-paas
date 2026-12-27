import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(180_000);
test.use({
  integrations: "postgresResize",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("resize replaces one private writer, retains SQL data and settles each guest at its own size", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  page.setDefaultTimeout(15000);
  const refresh = await seed(db, host, 8000);
  // Advance the synthetic compute clock at each confirmed stop. SQL
  // readiness and idle timers continue on their independent clocks.
  host.workload.elapsed = (scope, ms) => (scope.action === "stop" ? ms : 0);
  await db.exec(`
    SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000);
    INSERT INTO "UserAccounts" ("ownerId", plan) VALUES ('user_capacity','Starter')`);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Inventory");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Inventory" });
  const hardware = project.getByRole("button", {
    name: "Hardware for Database",
  });
  const frontend = project.getByRole("button", {
    name: "Hardware for Frontend",
  });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  await frontend.click();
  await click("Save hardware");
  await frontend.click();
  await click("Request start");
  await click("Start VM check");
  await expect(dialog.getByRole("status")).toContainText("VM running");
  const sibling = structuredClone([...host.workload.vms.values()][0]!);
  await click("Close dialog");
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
  const endpoint = sql.privatePort();
  const writers = () =>
    [...host.workload.vms.values()].filter((vm) => vm.postgres);
  const first = writers()[0]!;
  const change = (guest: typeof first, version: number, choice: object) =>
    page.request.post(
      `${origin}/api/projects/${guest.projectId}/services/${guest.serviceId}/postgres`,
      {
        headers: { Origin: origin },
        data: {
          action: "resize",
          requestId: guest.requestId,
          executionId: guest.executionId,
          environmentId: guest.environmentId,
          version,
          choice,
        },
      },
    );
  const client = await sql.client("private", password);
  await client.query("CREATE TABLE stock (quantity int)");
  await client.query("INSERT INTO stock VALUES (68)");
  const disconnected = new Promise<void>((resolve) =>
    client.once("end", resolve),
  );
  const reconnect = async () => {
    expect(sql.privatePort()).toBe(endpoint);
    const connection = await sql.client("private", password);
    expect((await connection.query("SELECT * FROM stock")).rows).toEqual([
      { quantity: 68 },
    ]);
    await connection.end();
    expect(await sql.denied("external", password)).toBe(true);
    expect(host.workload.vms.get(sibling.executionId)).toEqual(sibling);
  };
  const used = async () => {
    const response = await page.request.get(origin + "/api/trpc/account.plan");
    return (await response.json()).result.data.json.usedCuHours;
  };

  await refresh();
  await dialog.getByText("Fixed · 0.25 CU").click();
  const fixed = dialog.getByLabel("Fixed size");
  await expect(fixed.locator("option")).toHaveCount(5);
  expect((await change(first, 0, { cu: 0.75 })).status()).toBe(400);
  expect((await change(first, 0, { cu: 3 })).status()).toBe(400);
  expect((await change(first, 0, { range: { min: 2, max: 4 } })).status()).toBe(
    400,
  );
  host.workload.evidence.memoryAvailableBytes = 7_000_000_000;
  await refresh();
  await fixed.selectOption("2");
  await click("Apply size");
  await expect(dialog.getByRole("alert")).toContainText("capacity");
  expect(
    (await change(first, 0, { range: { min: 0.25, max: 2 } })).status(),
  ).toBe(409);
  expect(writers()).toEqual([first]);
  expect((await client.query("SELECT * FROM stock")).rows).toEqual([
    { quantity: 68 },
  ]);
  expect(await used()).toBe(0);
  host.workload.evidence.memoryAvailableBytes = 19_000_000_000;
  await refresh();
  await fixed.selectOption("0.5");
  await click("Apply size");
  await expect(dialog.getByText("Fixed · 0.5 CU")).toBeVisible({
    timeout: 20000,
  });
  await disconnected;
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Saved size · 0.5 vCPU · 2 GB/)).toBeVisible();
  await expect(dialog.getByText("Fixed · 0.5 CU")).toBeVisible();
  expect(writers()).toHaveLength(1);
  const second = writers()[0]!;
  expect(second).toMatchObject({
    cpuMillicores: 500,
    memoryBytes: 2_000_000_000,
    volumeId: first.volumeId,
    nodeId: first.nodeId,
    postgres: { initialize: false },
  });
  expect(second.executionId).not.toBe(first.executionId);
  const initialUsage = 250 * host.workload.durations.get(first.executionId)!;
  expect(initialUsage).toBeGreaterThan(0);
  expect(await used()).toBe(initialUsage / 3_600_000_000);
  await reconnect();

  await dialog.getByText("Suspend after 5 minutes").click();
  await dialog.getByLabel("Keep running").check();
  await click("Save idle settings");
  await expect(dialog.getByText("Always on")).toBeVisible();
  await dialog.getByText("Fixed · 0.5 CU").click();
  await dialog.getByLabel("Autoscale").check();
  await dialog.getByLabel("Minimum size").selectOption("0.5");
  const maximum = dialog.getByLabel("Maximum size");
  await expect(maximum.locator("option")).toHaveCount(2);
  await maximum.selectOption("1");
  await click("Apply size");
  const range = dialog.getByText("Autoscale · 0.5–1 CU");
  await expect(range).toBeVisible();
  await page.reload();
  await hardware.click();
  await expect(range).toBeVisible();
  expect(writers()).toEqual([second]);
  expect((await change(first, 0, { cu: 1 })).status()).toBe(404);
  expect((await change(second, 0, { cu: 1 })).status()).toBe(404);

  // Sustained real query work, bounded independently of the scaling decision.
  const busy = await sql.client("private", password);
  await busy.query("SET statement_timeout = '20s'");
  const interrupted = busy
    .query(
      "SELECT count(*) FROM generate_series(1,30000) a CROSS JOIN generate_series(1,30000) b",
    )
    .then(
      () => false,
      () => true,
    );
  await expect(dialog.getByText(/Saved size · 1 vCPU · 4 GB/)).toBeVisible({
    timeout: 25000,
  });
  expect(await interrupted).toBe(true);
  await busy.end();
  const third = writers()[0]!;
  expect(third.cpuMillicores).toBe(1000);
  expect(third.volumeId).toBe(first.volumeId);
  const afterLoad =
    initialUsage + 500 * host.workload.durations.get(second.executionId)!;
  expect(await used()).toBe(afterLoad / 3_600_000_000);
  await reconnect();
  await expect(range).toBeVisible();
  await expect(dialog.getByText("Always on")).toBeVisible();

  // Short statements can finish between observations. They still interrupt
  // the quiet minute, even on an existing pooled connection.
  const pooled = await sql.client("private", password);
  await sql.advanceIdle(32);
  await pooled.query("SELECT quantity FROM stock");
  await sql.advanceIdle(32);
  const policy = await page.request.post(
    `${origin}/api/projects/${third.projectId}/services/${third.serviceId}/postgres`,
    {
      headers: { Origin: origin },
      data: {
        action: "read",
        requestId: third.requestId,
        executionId: third.executionId,
        environmentId: third.environmentId,
      },
    },
  );
  await pooled.end();
  expect(policy.ok()).toBe(true);
  expect((await policy.json()).compute).toMatchObject({
    cu: 1,
    waiting: false,
  });
  expect(writers()).toEqual([third]);

  await sql.advanceIdle(65);
  await expect(dialog.getByText(/Saved size · 0.5 vCPU · 2 GB/)).toBeVisible({
    timeout: 15000,
  });
  await page.reload();
  await hardware.click();
  await expect(range).toBeVisible();
  expect(writers()).toHaveLength(1);
  expect(writers()[0]!.cpuMillicores).toBe(500);
  const settled =
    afterLoad + 1000 * host.workload.durations.get(third.executionId)!;
  expect(await used()).toBe(settled / 3_600_000_000);
  await reconnect();

  const fourth = writers()[0]!;
  host.loseReply.add(fourth.executionId);
  await refresh();
  await range.click();
  await dialog.getByLabel("Autoscale").uncheck();
  await fixed.selectOption("1");
  await click("Apply size");
  await expect(dialog.getByRole("status")).toContainText("Recovery required", {
    timeout: 15000,
  });
  expect(writers()).toHaveLength(0);
  expect(await used()).toBe(settled / 3_600_000_000);
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Saved size · 0.5 vCPU/)).toBeVisible();
  sql.loseNextStart();
  await click("Inspect");
  await expect.poll(() => writers().length).toBe(1);
  await expect(dialog.getByRole("status")).toContainText("Recovery required");
  const uncertain = writers()[0]!;
  expect(uncertain.volumeId).toBe(first.volumeId);
  expect(await sql.denied("private", password)).toBe(true);
  const total =
    settled + 500 * host.workload.durations.get(fourth.executionId)!;
  expect(await used()).toBe(total / 3_600_000_000);
  await click("Inspect");
  await expect(dialog.getByText("Fixed · 1 CU")).toBeVisible();
  expect(writers()).toEqual([uncertain]);
  expect(await used()).toBe(total / 3_600_000_000);
  await reconnect();

  // After a verified detach the replacement must fail closed when the
  // retained cluster cannot prove its storage guards.
  host.loseReply.add(uncertain.executionId);
  await dialog.getByText("Fixed · 1 CU").click();
  await fixed.selectOption("0.25");
  await click("Apply size");
  await expect(dialog.getByRole("status")).toContainText("Recovery required");
  await sql.setEventTriggers(false);
  await click("Inspect");
  await expect(dialog.getByText(/Changing to 0.25 CU/)).toBeVisible({
    timeout: 15000,
  });
  await expect(dialog.getByRole("status")).toContainText("Recovery required");
  await click("Stop database");
  await expect(dialog.getByRole("status")).toContainText("Resize failed");
  await sql.setEventTriggers(true);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText(/Saved size · 1 vCPU/)).toBeVisible();
  await refresh();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("Fixed · 1 CU")).toBeVisible();
  await reconnect();

  // An automatic downsize is not consumer activity. Keep the elapsed
  // idle interval and preserve the policy across cold wake.
  await dialog.getByText("Always on").click();
  await dialog.getByLabel("Keep running").uncheck();
  await click("Save idle settings");
  await expect(dialog.getByText("Suspend after 5 minutes")).toBeVisible();
  await dialog.getByText("Fixed · 1 CU").click();
  await dialog.getByLabel("Autoscale").check();
  await dialog.getByLabel("Minimum size").selectOption("0.5");
  await maximum.selectOption("1");
  await click("Apply size");
  await expect(range).toBeVisible();
  await sql.advanceIdle(65);
  await expect(dialog.getByText(/Saved size · 0.5 vCPU/)).toBeVisible({
    timeout: 15000,
  });
  await sql.advanceIdle(242);
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
    { timeout: 15000 },
  );
  expect(writers()).toHaveLength(0);
  await refresh();
  await reconnect();
  await expect(range).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByText("Suspend after 5 minutes")).toBeVisible();
});
