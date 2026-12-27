import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.setTimeout(180_000);
test.use({
  integrations: "postgresIdle",
  screenshot: "off",
  trace: "off",
  video: "off",
});

test("only an authorized connection wakes an idle writer on its retained volume", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  page.setDefaultTimeout(15000);
  const refresh = await seed(db, host, 8000);
  // This journey advances the synthetic compute clock only at stop.
  host.workload.elapsed = (scope, ms) => (scope.action === "stop" ? ms : 0);
  await db.exec(`
    SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 1000);
    INSERT INTO "UserAccounts" ("ownerId", plan) VALUES ('user_capacity','Starter')`);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Warehouse");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Warehouse" });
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
  await click("Provision PostgreSQL");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog.getByText("Suspend after 5 minutes").click({ timeout: 10000 });
  const guest = [...host.workload.vms.values()].find((item) => item.postgres)!;
  const { projectId, serviceId, environmentId, requestId, executionId } = guest;
  const path = `${origin}/api/projects/${projectId}/services/${serviceId}/postgres`;
  const update = (seconds: number | null) =>
    page.request.post(path, {
      headers: { Origin: origin },
      data: {
        environmentId,
        requestId,
        executionId,
        action: "idle",
        version: 0,
        seconds,
      },
    });
  expect((await update(299)).status()).toBe(400);
  await dialog.getByLabel("Keep running").check();
  await click("Save idle settings");
  await expect(dialog.getByText("Always on")).toBeVisible();
  expect((await update(360)).status()).toBe(409);
  await page.reload();
  await hardware.click();
  await dialog.getByText("Always on").click();
  await dialog.getByLabel("Keep running").uncheck();
  await dialog.getByLabel("Idle time in seconds").fill("360");
  await click("Save idle settings");
  await expect(dialog.getByText("Suspend after 6 minutes")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.setViewportSize({ width: 1280, height: 820 });
  await click("Show password");
  const password = await dialog.getByLabel("Consumer password").inputValue();
  await click("Hide password");
  await click("Close dialog");
  const frontend = project.getByRole("button", {
    name: "Hardware for Frontend",
  });
  await frontend.click();
  await click("Save hardware");
  await frontend.click();
  await click("Request start");
  await click("Start VM check");
  await expect(dialog.getByRole("status")).toContainText("VM running");
  const sibling = structuredClone(
    [...host.workload.vms.values()].find(
      (item) => item.workload === "frontend",
    )!,
  );
  expect(sibling.projectId).toBe(projectId);
  await click("Close dialog");
  await hardware.click();
  const postgres = host.postgres!;
  const client = await postgres.client("private", password);
  await client.query("CREATE TABLE stock (quantity int)");
  await client.query("BEGIN");
  await client.query("INSERT INTO stock VALUES (67)");
  await postgres.advanceIdle(361);
  await client.query("COMMIT");
  await postgres.advanceIdle(350);
  expect((await client.query("SELECT quantity FROM stock")).rows).toEqual([
    { quantity: 67 },
  ]);
  const ended = new Promise<void>((resolve) => client.once("end", resolve));
  await postgres.advanceIdle(350);
  expect(await postgres.denied("private", "unrelated")).toBe(true);
  await postgres.advanceIdle(11);
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
    { timeout: 15000 },
  );
  await ended;
  await page.reload();
  await expect(project.getByText("Suspended after inactivity")).toBeVisible();
  expect(host.workload.vms.has(guest.executionId)).toBe(false);
  const endpoint = postgres.privatePort();
  await postgres.restartGateway(guest);
  async function used() {
    const response = await page.request.get(origin + "/api/trpc/account.plan");
    return (await response.json()).result.data.json.usedCuHours;
  }
  const charged = 250 * host.workload.durations.get(executionId)!;
  expect(charged).toBeGreaterThan(0);
  expect(await used()).toBe(charged / 3600000000);
  await hardware.click();
  await expect(
    dialog.getByText(`${serviceId}.postgres.internal:5432`),
  ).toBeVisible();
  await click("Close dialog");
  await db.exec(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"='user_capacity'`,
  );
  expect(await postgres.denied("private", password)).toBe(true);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$1 WHERE "ownerId"='user_capacity'`,
    [charged],
  );
  await refresh();
  expect(await postgres.denied("external", password)).toBe(true);
  expect(await postgres.denied("unrelated", password)).toBe(true);
  expect(await postgres.denied("service", password)).toBe(true);
  expect(await postgres.denied("private", password, false)).toBe(true);
  expect(await postgres.denied("private", "0".repeat(64))).toBe(true);
  expect([...host.workload.vms.values()]).toEqual([sibling]);
  const [one, two] = await Promise.all([
    postgres.client("private", password),
    postgres.client("private", password),
  ]);
  expect(postgres.privatePort()).toBe(endpoint);
  for (const connection of [one, two]) {
    expect((await connection.query("SELECT quantity FROM stock")).rows).toEqual(
      [{ quantity: 67 }],
    );
    await connection.end();
  }
  const writers = [...host.workload.vms.values()].filter(
    (item) => item.postgres,
  );
  expect(writers).toHaveLength(1);
  expect(writers[0]).toMatchObject({
    volumeId: guest.volumeId,
    serviceId,
    postgres: { initialize: false },
  });
  expect(writers[0]!.executionId).not.toBe(executionId);
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible();
  await expect(dialog.getByText("Suspend after 6 minutes")).toBeVisible();
  await expect(
    dialog.getByText(`${serviceId}.postgres.internal:5432`),
  ).toBeVisible();
  // A lost stop reply must hold capacity and block SQL until inspection.
  await dialog.getByText("External access off").click();
  await dialog.getByLabel("Allowed IP addresses").fill("127.0.0.1");
  await click("Enable external access");
  await expect(dialog.getByText("External access on")).toBeVisible();
  host.loseReply.add(writers[0]!.executionId);
  await postgres.advanceIdle(361);
  await expect(dialog.getByRole("status")).toContainText("Recovery required", {
    timeout: 15000,
  });
  expect(await used()).toBe(charged / 3600000000);
  expect(await postgres.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await click("Inspect");
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
  );
  const total =
    charged + 250 * host.workload.durations.get(writers[0]!.executionId)!;
  expect(await used()).toBe(total / 3600000000);
  // The broker can be ready even when management loses the signed start.
  await refresh();
  postgres.loseNextStart();
  expect(await postgres.denied("external", password)).toBe(true);
  await expect(dialog.getByRole("status")).toContainText("Recovery required");
  const uncertain = [...host.workload.vms.values()].find(
    (item) => item.postgres,
  )!;
  expect(uncertain.volumeId).toBe(guest.volumeId);
  expect(await postgres.denied("private", password)).toBe(true);
  await click("Inspect");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible();
  const resumed = await postgres.client("external", password);
  expect((await resumed.query("SELECT quantity FROM stock")).rows).toEqual([
    { quantity: 67 },
  ]);
  await resumed.end();
  expect(host.workload.vms.get(uncertain.executionId)).toEqual(uncertain);
  await postgres.advanceIdle(361);
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
  );
  // A sleeping database must accept revocation without starting the writer.
  await dialog.getByText("External access on").click();
  await click("Disable external access");
  await expect(dialog.getByText("External access off")).toBeVisible();
  await page.reload();
  await hardware.click();
  await expect(dialog.getByText("External access off")).toBeVisible();
  expect(await postgres.denied("external", password)).toBe(true);
  expect([...host.workload.vms.values()]).toEqual([sibling]);
  await expect(dialog.getByRole("status")).toContainText(
    "Suspended after inactivity",
  );
  await click("Stop database");
  await expect(dialog.getByText(/Database stopped/)).toBeVisible();
  await page.reload();
  expect(await postgres.denied("private", password)).toBe(true);
  expect(await postgres.denied("external", password)).toBe(true);
  // Exhaustion at termination takes precedence over an idle timeout.
  // Restoring the shared allowance alone cannot authorize this writer.
  await refresh();
  await hardware.click();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible();
  await db.exec(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"='user_capacity'`,
  );
  await postgres.advanceIdle(361);
  await expect(dialog.getByRole("status")).toContainText(
    "Compute allowance exhausted",
  );
  await db.exec(
    `UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="includedMilliCuMs"+3600000000 WHERE "ownerId"='user_capacity'`,
  );
  await page.reload();
  await refresh();
  expect(await postgres.denied("private", password)).toBe(true);
  await frontend.click();
  await expect(dialog.getByRole("status")).toContainText("VM running");
  expect([...host.workload.vms.values()]).toEqual([sibling]);
});
