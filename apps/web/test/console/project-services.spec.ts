import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);

test.beforeAll(async ({ consoleApp: { db } }) => {
  // Stay above the explicit IDs used and fenced by the disposal fixture.
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 10000)`,
  );
});

test.afterEach(async ({ consoleApp: { host, db } }) => {
  const userId = host.identity.id;
  host.identity.id = "user_owner";
  if (userId === "user_owner") return;
  // Other journeys check the exact inventory of the shared disposable target.
  await db.query('DELETE FROM "ProjectServices" WHERE "createdBy" = $1', [
    userId,
  ]);
  await db.query('DELETE FROM "Projects" WHERE "userId" = $1', [userId]);
  await db.query('DELETE FROM "GithubAppInstallations" WHERE "userId" = $1', [
    userId,
  ]);
});

test("boot evidence alone leaves hardware unavailable", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_unverified_hardware";
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Nursery");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name: "Hardware for Database" }).click({
    timeout: 15_000,
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("No verified sizes available.")).toBeVisible();
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Save hardware" }),
  ).toHaveCount(0);
});

test("the hourly service limit leaves a new project and an existing project unchanged", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_hourly_limit";
  await db.exec(`
    WITH project AS (
      INSERT INTO "Projects" (name, "userId", "createdBy")
      VALUES ('Reports', 'user_hourly_limit', 'user_hourly_limit') RETURNING id
    )
    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy")
    SELECT id, 'job', 'Job ' || n, 'user_hourly_limit'
    FROM project CROSS JOIN generate_series(1, 10) AS n;
  `);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Sales");
  await page.getByRole("checkbox", { name: "Database" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "10 new services per hour" }),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: "Database", exact: true }).uncheck();
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Sales" })).toHaveCount(1);
  await page
    .getByRole("region", { name: "Reports" })
    .getByRole("button", { name: "Add service" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Backend" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "10 new services per hour",
  );
  await page.reload();
  await expect(page.getByText("Not running")).toHaveCount(10);
});

test("an owner can create an empty project without connecting GitHub", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_empty_project";
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  const name = page.getByLabel("Project name");
  await expect(name).toBeVisible({ timeout: 15_000 });
  await name.fill("Orchard");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Orchard" })).toBeVisible({
    timeout: 15_000,
  });
  await page.reload();
  await expect(page.getByText("No services yet")).toBeVisible();
  const project = page.getByRole("region", { name: "Orchard" });
  await expect(project.getByText("Production", { exact: true })).toHaveCount(1);
  await expect(project.getByText(/preview|staging/i)).toHaveCount(0);
});

test("connecting GitHub returns to the chosen service instead of starting a project", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_connect_source";
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Orchard");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("checkbox", { name: "Backend" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name: "Source for Backend" }).click();

  // Return through the real callback with the state issued by the console.
  await page.route("https://github.com/**", async (route) => {
    const start = new URL(route.request().url());
    const callback = new URL("/connect/github", origin);
    callback.searchParams.set("state", start.searchParams.get("state") ?? "");
    callback.searchParams.set("installation_id", "456");
    callback.searchParams.set("code", "fixture-code");
    await route.fulfill({
      status: 302,
      headers: { location: callback.href },
    });
  });
  const dialog = page.getByRole("dialog", { name: "Backend source" });
  await dialog.getByRole("button", { name: "Connect GitHub" }).click();
  await expect(dialog.getByLabel("GitHub repository")).toBeVisible({
    timeout: 15_000,
  });
  await dialog
    .getByLabel("GitHub repository")
    .selectOption({ label: "studio/storefront" });
  await dialog.getByRole("button", { name: "Save source" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByText("main", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("an owner saves a production source on a phone without starting work", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_production_source";
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
    VALUES ('user_production_source', 'user_production_source', 456, 'completed');
  `);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Market");
  for (const type of ["Frontend", "Backend", "Database", "Job service"]) {
    await page.getByRole("checkbox", { name: type }).check();
  }
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Market" });
  await expect(project.getByText("Not running")).toHaveCount(4, {
    timeout: 15_000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  const edit = project.getByRole("button", { name: "Source for Frontend" });
  await expect(edit).toBeVisible();
  await edit.click();
  const dialog = page.getByRole("dialog");
  const repo = dialog.getByLabel("GitHub repository");
  await repo.selectOption({ label: "studio/storefront" });
  const useDefault = dialog.getByLabel("Use default branch");
  await expect(useDefault).toBeChecked();
  await dialog.getByLabel("Source root").fill("apps/site");
  await dialog.getByLabel("Install command").fill("npm ci");
  await dialog.getByLabel("Build command").fill("npm run build");
  await dialog.getByLabel("Start command").fill("npm start");
  const save = dialog.getByRole("button", { name: "Save source" });
  await expect(save).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: test.info().outputPath("production-source-phone.png"),
  });
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(project.getByText("Not running")).toHaveCount(4);
  await expect(project.getByText("main", { exact: true })).toBeVisible();
  await edit.click();
  await expect(repo).toHaveValue("4567");
  await expect(useDefault).toBeChecked();
  await expect(dialog.getByLabel("Source root")).toHaveValue("apps/site");
  await expect(dialog.getByLabel("Install command")).toHaveValue("npm ci");
  await expect(dialog.getByLabel("Build command")).toHaveValue("npm run build");
  await expect(dialog.getByLabel("Start command")).toHaveValue("npm start");
  await expect(dialog.getByText(/aaaaaaa/)).toBeVisible();
});

test("code services keep independent production settings when GitHub access changes", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_source_choices";
  await db.exec(`
    INSERT INTO "GithubAppInstallations" ("userId", "createdBy", "installationId", state)
    VALUES ('user_source_choices', 'user_source_choices', 457, 'completed');
  `);
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Orders");
  for (const type of ["Frontend", "Backend", "Database", "Job service"]) {
    await page.getByRole("checkbox", { name: type }).check();
  }
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Orders" });
  await expect(project.getByText("Not running")).toHaveCount(4, {
    timeout: 15_000,
  });
  await expect(project.getByRole("button", { name: /Source for/ })).toHaveCount(
    3,
  );

  async function resources() {
    const result = await db.query(`
      SELECT g.*, (SELECT count(*) FROM "Deployments") AS deployments,
        (SELECT count(*) FROM "DeploymentDispatches") AS dispatches
      FROM "MonthlyComputeGrants" g WHERE "ownerId" = 'user_source_choices'
    `);
    return result.rows;
  }
  const before = await resources();
  expect(before).toHaveLength(1);
  const dialog = page.getByRole("dialog");
  const repository = dialog.getByLabel("GitHub repository");
  const useDefault = dialog.getByLabel("Use default branch");
  const branch = dialog.getByLabel("Deployed branch");
  const root = dialog.getByLabel("Source root");
  const start = dialog.getByLabel("Start command");
  const save = dialog.getByRole("button", { name: "Save source" });
  const settings = [
    ["Frontend", "studio/storefront", "site", null, "aaaaaaaa"],
    ["Backend", "studio/storefront", "api", "release/api", "bbbbbbbb"],
    ["Job service", "studio/tools", "invoices", "stable", "cccccccc"],
  ] as const;
  for (const [service, repo, directory, ref] of settings) {
    await project
      .getByRole("button", { name: "Source for " + service })
      .click();
    await expect(repository).toBeVisible({ timeout: 15_000 });
    await repository.selectOption({ label: repo }, { timeout: 5000 });
    if (ref) {
      await useDefault.uncheck();
      await branch.fill(ref);
    }
    await root.fill(directory);
    await start.fill("npm run " + directory);
    await save.click();
    await expect(dialog).toBeHidden();
  }
  await page.reload();
  for (const [service, repo, directory, ref, commit] of settings) {
    await project
      .getByRole("button", { name: "Source for " + service })
      .click();
    await expect(repository.locator("option:checked")).toHaveText(repo);
    await expect(root).toHaveValue(directory);
    await expect(start).toHaveValue("npm run " + directory);
    await expect(useDefault).toBeChecked({ checked: !ref });
    if (ref) {
      await expect(branch).toHaveValue(ref);
    }
    await expect(dialog.getByText(commit)).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
  }

  const edit = project.getByRole("button", { name: "Source for Backend" });
  await edit.click();
  await repository.selectOption({ label: "studio/tools" });
  await branch.fill("stable");
  // This repository is still readable, but the owner's new installation excludes it.
  await db.exec(`
    UPDATE "GithubAppInstallations" SET "installationId" = 456
    WHERE "userId" = 'user_source_choices';
  `);
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Check GitHub access");
  await page.reload();
  await expect(project.getByText("Not running")).toHaveCount(4);
  await edit.click();
  await expect(repository.locator("option:checked")).toHaveText(
    "studio/storefront",
  );
  await expect(branch).toHaveValue("release/api");
  await expect(dialog.getByText("bbbbbbbb")).toBeVisible();
  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await project.getByRole("button", { name: "Source for Job service" }).click();
  await expect(dialog.getByRole("alert")).toContainText("studio/tools");
  await expect(root).toHaveValue("invoices");
  await expect(save).toBeDisabled();
  expect(await resources()).toEqual(before);
});

test("each service type can be the only service in a project", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_single_service";
  await openConsole(page, origin);
  for (const type of ["Frontend", "Backend", "Database", "Job service"]) {
    await page.getByRole("link", { name: "New project" }).click();
    const project = type + " only";
    await page.getByLabel("Project name").fill(project);
    const option = page.getByRole("checkbox", { name: type });
    await expect(option).toBeVisible();
    await option.check();
    await page.getByLabel(type + " name").fill("Orchard service");
    await page.getByRole("button", { name: "Create project" }).click();
    const card = page.getByRole("region", { name: project });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await page.reload();
    await expect(card.getByText("Orchard service")).toBeVisible();
    await expect(card.getByText(type, { exact: true })).toBeVisible();
    await expect(card.getByText("Not running")).toHaveCount(1);
  }
});

test("an owner adds another job to a mixed project on a phone", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_mixed_project";
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Market");
  for (const [type, name] of [
    ["Frontend", "Storefront"],
    ["Backend", "Orders"],
    ["Database", "Inventory"],
    ["Job service", "Invoices"],
  ] as const) {
    await page.getByRole("checkbox", { name: type }).check();
    await page.getByLabel(type + " name").fill(name);
  }
  await page.screenshot({ path: test.info().outputPath("create-project.png") });
  await page.getByRole("button", { name: "Create project" }).click();
  const card = page.getByRole("region", { name: "Market" });
  await expect(card.getByText("Not running")).toHaveCount(4, {
    timeout: 15_000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  const add = card.getByRole("button", { name: "Add service" });
  await expect(add).toBeInViewport({ ratio: 1 });
  await add.click();
  const dialog = page.getByRole("dialog");
  for (const type of ["Frontend", "Backend", "Database"]) {
    await expect(dialog.getByRole("checkbox", { name: type })).toBeDisabled();
  }
  await dialog.getByRole("checkbox", { name: "Job service" }).check();
  await dialog.getByLabel("Job service name").fill("Reports");
  await page.screenshot({ path: test.info().outputPath("add-job-phone.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("Reports")).toBeVisible();
  await page.reload();
  await expect(card.getByText("Not running")).toHaveCount(5);
  for (const name of [
    "Storefront",
    "Orders",
    "Inventory",
    "Invoices",
    "Reports",
  ]) {
    await expect(card.getByText(name, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.screenshot({ path: test.info().outputPath("services-phone.png") });
});

test("a large account can add projects, apps and jobs without new compute or deployments", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_many_projects";
  await openConsole(page, origin);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs" = 135000000000
    WHERE "ownerId" = 'user_many_projects';
    WITH history AS (
      INSERT INTO "Projects" (name, "userId", "createdBy", "createdAt")
      SELECT 'Project ' || n, 'user_many_projects', 'user_many_projects', now() - interval '1 week'
      FROM generate_series(1, 201) AS n RETURNING id
    )
    INSERT INTO "ProjectServices" ("projectId", kind, name, "createdBy", "createdAt")
    SELECT id, kind::"ServiceKind", kind, 'user_many_projects', now() - interval '1 week'
    FROM history CROSS JOIN (VALUES ('frontend'), ('job')) AS types(kind);
  `);
  async function resources() {
    const result = await db.query(`
      SELECT g.*, (SELECT count(*) FROM "Deployments") AS deployments,
        (SELECT count(*) FROM "DeploymentDispatches") AS dispatches
      FROM "MonthlyComputeGrants" g WHERE "ownerId" = 'user_many_projects'
    `);
    return result.rows;
  }
  const before = await resources();
  expect(before).toHaveLength(1);
  await page.getByRole("link", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Orchard");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("checkbox", { name: "Job service" }).check();
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Orchard" });
  await expect(project.getByText("Not running")).toHaveCount(2, {
    timeout: 20_000,
  });
  await page.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByRole("definition")).toHaveText(["202", "404", "0"]);
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await expect(page.getByText("37.5 of 200 CU-hours used")).toBeVisible({
    timeout: 15_000,
  });
  expect(await resources()).toEqual(before);
});

test("the owner can check the shared Free limits before creating a project", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_project_limits";
  await page.setViewportSize({ width: 375, height: 812 });
  await openConsole(page, origin);
  await page.getByRole("link", { name: "New project" }).click();
  await expect(page.getByLabel("Project name")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("Shared limits")).toBeVisible();
  const connect = page.getByRole("button", { name: "Connect GitHub" });
  await expect(connect).toHaveCount(0);
  const github = page.getByRole("tab", { name: "Import from GitHub" });
  await expect(github).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("new-phone.png") });
  await page.getByLabel("Project name").fill("Market");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByLabel("Frontend name").fill("Storefront");
  await github.click();
  await expect(connect).toBeVisible();
  await expect(page.getByLabel("Project name")).toBeHidden();
  await page.getByRole("tab", { name: "Choose services" }).click();
  await expect(page.getByLabel("Project name")).toHaveValue("Market");
  await expect(page.getByLabel("Frontend name")).toHaveValue("Storefront");
  await page.getByText("Shared limits").click();
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible({
    timeout: 15_000,
  });
  for (const limit of [
    "4 CU active",
    "3 CU for apps and databases",
    "2 GB persistent data",
    "2 GB artifacts and task data",
    "8 GB backups",
    "3 GB temporary storage",
    "5 GB outbound per month",
    "10 new services per hour",
    "120 management requests per minute",
  ]) {
    await expect(page.getByText(limit, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.screenshot({
    path: test.info().outputPath("limits-phone.png"),
    fullPage: true,
  });
});

test("a stale service form reports the conflict and lets the owner save the remaining job", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_competing_requests";
  await openConsole(page, origin);
  const create = await page.request.post(`${origin}/api/trpc/project.create`, {
    headers: { Origin: origin },
    data: { json: { name: "Books", services: [] } },
  });
  expect(create.status()).toBe(200);
  const projectId = (await create.json()).result.data.json.id;
  await page.goto(`${origin}/projects`);
  const project = page.getByRole("region", { name: "Books" });
  await project.getByRole("button", { name: "Add service" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Backend" }).check();
  await dialog.getByRole("checkbox", { name: "Job service" }).check();
  await dialog.getByLabel("Job service name").fill("Reminders");

  const competing = await page.request.post(
    `${origin}/api/trpc/project.addServices`,
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId,
          services: [{ name: "Book search", kind: "backend" }],
        },
      },
    },
  );
  expect(competing.status()).toBe(200);
  const save = dialog.getByRole("button", { name: "Save" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("already exists");
  await expect(
    dialog.getByRole("checkbox", { name: "Backend" }),
  ).toBeDisabled();
  await expect(dialog.getByLabel("Backend name")).toBeHidden();
  await expect(dialog.getByLabel("Job service name")).toHaveValue("Reminders");
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(project.getByText("Book search")).toBeVisible();
  await expect(project.getByText("Reminders")).toHaveCount(1);
  await expect(project.getByText("Not running")).toHaveCount(2);
});
