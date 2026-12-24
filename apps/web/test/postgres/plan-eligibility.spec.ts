import { expect } from "@playwright/test";
import { seed } from "../console/capacity-fixture";
import { openConsole, test } from "../console/fixture";

test.use({
  integrations: "postgresPlan",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("a database above the Free ceiling disconnects and reopens the retained SQL data only at an explicitly chosen size", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  host.workload.evidence.memoryBytes = 40000000000;
  host.workload.evidence.memoryAvailableBytes = 36000000000;
  const refresh = await seed(db, host, 16000);
  await db.exec(`
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Stock','database','user_capacity');
    INSERT INTO "UserAccounts" ("ownerId",plan,"planExpiresOn")
    VALUES ('user_capacity','Starter',date_trunc('month',now() at time zone 'UTC')+interval '1 month');
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const hardware = page.getByRole("button", { name: "Hardware for Stock" });
  const dialog = page.getByRole("dialog");
  const click = (name: string) =>
    dialog.getByRole("button", { name, exact: true }).click();
  const profile = dialog.getByLabel("CPU and memory");
  await hardware.click();
  await profile.selectOption("pg-4");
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
  const first = [...host.workload.vms.values()][0]!;
  const client = await sql.client("private", password);
  await client.query("CREATE TABLE stock (quantity int)");
  await client.query("INSERT INTO stock VALUES (42)");
  const ended = new Promise<void>((resolve) => client.once("end", resolve));
  await click("Close dialog");
  await refresh();
  // The SQL broker timestamps storage samples with its own real clock.
  // Move the paid-through date to the current UTC boundary so both clocks
  // stay aligned. The app journey advances the management clock instead.
  await db.exec(`
    UPDATE "UserAccounts" SET "planExpiresOn"=date_trunc('month',now() at time zone 'UTC')
    WHERE "ownerId"='user_capacity'
  `);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  await ended;
  expect(await sql.denied("private", password)).toBe(true);
  await page.reload();
  await hardware.click();
  await expect(dialog).toContainText("Paused · Size unavailable on Free");
  await expect(dialog).toContainText("Data retained");
  await expect(profile).toHaveValue("");
  await profile.selectOption("pg-0.25");
  await click("Save hardware");
  expect(host.workload.vms.size).toBe(0);
  await hardware.click();
  await click("Request start");
  await click("Start database");
  await expect(dialog.getByText("PostgreSQL 18.6 running")).toBeVisible({
    timeout: 30000,
  });
  expect([...host.workload.vms.values()]).toMatchObject([
    {
      volumeId: first.volumeId,
      cpuMillicores: 250,
      postgres: { initialize: false },
    },
  ]);
  const restored = await sql.client("private", password);
  expect((await restored.query("SELECT * FROM stock")).rows).toEqual([
    { quantity: 42 },
  ]);
  await restored.end();
});
