import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.use({ integrations: "hardware" });
test.setTimeout(120_000);

test.beforeAll(async ({ consoleApp: { db } }) => {
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 20000)`,
  );
});

test("deleting an unused project releases its storage choice but preserves the hourly creation count", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_unused_sizes";
  await db.exec(`
    WITH projects AS (
      INSERT INTO "Projects" (name, "userId", "createdBy")
      SELECT name, 'user_unused_sizes', 'user_unused_sizes'
      FROM (VALUES ('North'), ('South'), ('West')) AS names(name)
      RETURNING id
    )
    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
    SELECT id, 'database', 'Database', 'user_unused_sizes' FROM projects;

    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
    SELECT id, 'job', 'Daily ' || n, 'user_unused_sizes'
    FROM "Projects" CROSS JOIN generate_series(1, 7) AS jobs(n)
    WHERE "userId" = 'user_unused_sizes' AND name = 'North';
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const save = dialog.getByRole("button", { name: "Save hardware" });
  const hardware = (name: string) =>
    page
      .getByRole("region", { name })
      .getByRole("button", { name: "Hardware for Database" });

  for (const name of ["North", "South"]) {
    await hardware(name).click();
    await save.click();
    await expect(dialog).toBeHidden();
  }
  await hardware("West").click();
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "2 GB persistent data limit",
  );
  await dialog.getByRole("button", { name: "Close dialog" }).click();

  await page.getByRole("button", { name: "Manage North" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await dialog.getByRole("button", { name: "Delete project" }).click();
  await expect(hardware("North")).toHaveCount(0);
  await hardware("West").click();
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await hardware("West").click();
  await expect(dialog.getByText(/Saved size/)).toContainText("1 GB data");
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page
    .getByRole("region", { name: "West" })
    .getByRole("button", { name: "Add service" })
    .click();
  await dialog.getByRole("checkbox", { name: "Frontend" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "10 new services per hour",
  );
});

test("an owner can resize one production resource on a phone and keep every sibling stopped", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_sizes";
  await db.exec(
    `INSERT INTO "UserAccounts" ("ownerId", plan) VALUES ('user_sizes', 'Starter')`,
  );
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Warehouse");
  for (const type of ["Frontend", "Backend", "Database", "Job service"]) {
    await page.getByRole("checkbox", { name: type }).check();
  }
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Warehouse" });
  await expect(project.getByText("Not running")).toHaveCount(4, {
    timeout: 15_000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  const dialog = page.getByRole("dialog");
  const size = dialog.getByLabel("CPU and memory");
  const save = dialog.getByRole("button", { name: "Save hardware" });
  const choices = [
    ["Frontend", "0.5 vCPU · 256 MB · 0.5 CU", "256 MB"],
    ["Backend", "0.5 vCPU · 512 MB · 0.5 CU", "1 GB"],
    ["Database", "0.25 vCPU · 1 GB · 0.25 CU", "1 GB"],
    ["Job service", "0.5 vCPU · 256 MB · 0.5 CU", "256 MB"],
  ] as const;
  async function open(name: string) {
    await project.getByRole("button", { name: "Hardware for " + name }).click();
    await expect(size).toBeVisible();
    return dialog.getByLabel(
      name === "Job service" ? "Temporary storage" : "Persistent data",
    );
  }
  for (const [name, profile, volume] of choices) {
    const storage = await open(name);
    await size.selectOption({ label: profile });
    await storage.selectOption({ label: volume });
    await expect(save).toBeInViewport({ ratio: 1 });
    await save.click();
    await expect(dialog).toBeHidden();
  }
  const data = await open("Frontend");
  await size.selectOption({ label: "1 vCPU · 1 GB · 1 CU" });
  await data.selectOption({ label: "2 GB" });
  await page.screenshot({ path: test.info().outputPath("hardware-phone.png") });
  await save.click();
  await expect(dialog).toBeHidden();
  await open("Job service");
  await expect(dialog.getByLabel("Workload")).toBeVisible();
  await dialog.getByLabel("Workload").selectOption({ label: "Customer hook" });
  await expect(size.locator("option:checked")).toHaveText(
    "0.5 vCPU · 512 MB · 0.5 CU",
  );
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(project.getByText("Not running")).toHaveCount(4);
  const databaseData = await open("Database");
  await size.selectOption({ label: "2 vCPU · 8 GB · 2 CU" });
  await databaseData.selectOption({ label: "10 GB" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "12 GB persistent data limit",
  );
  await page.reload();
  for (const [name, profile, volume] of choices) {
    const storage = await open(name);
    await expect(dialog.getByText(/Saved size/)).toBeVisible();
    await expect(size.locator("option:checked")).toHaveText(
      name === "Frontend" ? "1 vCPU · 1 GB · 1 CU" : profile,
    );
    await expect(storage.locator("option:checked")).toHaveText(
      name === "Frontend" ? "2 GB" : volume,
    );
    if (name === "Frontend") {
      // The other CPU choice has only 256 MB of verified storage.
      await size.selectOption({ label: "0.5 vCPU · 256 MB · 0.5 CU" });
      await expect(save).toBeDisabled();
      await expect(storage).toHaveValue("");
      await storage.selectOption({ label: "256 MB" });
      await expect(save).toBeEnabled();
    }
    if (name === "Job service") {
      await dialog
        .getByLabel("Workload")
        .selectOption({ label: "Customer hook" });
      await expect(dialog.getByText(/Saved size/)).toContainText("512 MB");
      await expect(storage.locator("option:checked")).toHaveText("1 GB");
    }
    await dialog.getByRole("button", { name: "Close dialog" }).click();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.goto(origin + "/account");
  await expect(page.getByText("0 of 2,000 CU-hours used")).toBeVisible({
    timeout: 15_000,
  });
  for (const label of [
    "24 CU active",
    "2 builds at a time",
    "4 tasks or hooks at a time",
    "12 GB persistent data",
    "100 GB outbound per month",
    "100 Mbps outbound per instance",
    "30 new services per hour",
  ]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await page.goto(origin + "/projects");
  await open("Frontend");
  await db.exec(
    `UPDATE "UserAccounts" SET plan = 'Free' WHERE "ownerId" = 'user_sizes'`,
  );
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "This size is unavailable",
  );
  await page.reload();
  await open("Frontend");
  await expect(dialog.getByText(/Saved size/)).toContainText("2 GB");
  await expect(
    dialog.getByText("Your saved size is no longer available."),
  ).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(size.locator("option")).toHaveText([
    "Choose size",
    "0.5 vCPU · 256 MB · 0.5 CU",
  ]);
});
