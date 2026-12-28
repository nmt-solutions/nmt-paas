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

test("a new owner sees progress during sign-in and while the dashboard is loading", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_initial_feedback";
  await page.goto(origin);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  const signIn = page.getByRole("link", { name: "Log in" });
  // Hold the browser's default action so Playwright can inspect the old
  // document. Otherwise it waits for the cross-origin redirect to finish.
  await page.evaluate(() => {
    window.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
  });
  await signIn.click();
  const pending = page.getByRole("link", { name: "Opening sign-in…" });
  await expect(pending).toBeVisible();
  await pending.click();

  let finishList!: () => void;
  const projects = new Promise<void>((resolve) => {
    finishList = resolve;
  });
  await page.route("**/api/trpc/*project.list*", async (route) => {
    await projects;
    await route.continue();
  });
  try {
    await page.getByRole("link", { name: "Open console" }).click();
    const loading = page.getByRole("status", { name: "Loading dashboard" });
    await expect(
      loading.locator('[data-slot="skeleton"]').first(),
    ).toBeVisible();
  } finally {
    finishList();
  }
  await expect(page.getByRole("link", { name: /Frontend/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("first-project.png") });
});

test("slow navigation and repository requests show immediate feedback", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_loading_feedback";
  await openConsole(page, origin);
  await expect(
    page.getByRole("heading", { name: "No projects yet" }),
  ).toBeVisible({ timeout: 15000 });
  let finishNavigation!: () => void;
  const navigation = new Promise<void>((resolve) => {
    finishNavigation = resolve;
  });
  await page.route(
    (url) => url.pathname === "/projects/new",
    async (route) => {
      await navigation;
      await route.continue();
    },
  );
  try {
    await page.getByRole("link", { name: "New project" }).click();
    await expect(
      page.getByRole("status", { name: "Opening new project" }),
    ).toBeVisible();
  } finally {
    finishNavigation();
  }
  await expect(page.getByLabel("Project name")).toBeVisible();
  let finishLoading!: () => void;
  const repositories = new Promise<void>((resolve) => {
    finishLoading = resolve;
  });
  await page.route("**/api/trpc/*getUserGithubRepos*", async (route) => {
    await repositories;
    await route.continue();
  });
  try {
    await page.getByRole("checkbox", { name: "Backend" }).check();
    await expect(page.getByText("Checking GitHub access…")).toBeVisible();
    await expect(page.locator('[data-slot="skeleton"]').first()).toBeVisible();
  } finally {
    finishLoading();
  }
  await expect(
    page.getByRole("button", { name: "Connect GitHub" }),
  ).toBeVisible();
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

test("a frontend and backend keep their draft through a separate GitHub setup and authorization", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_github_onboarding";
  await page.setViewportSize({ width: 375, height: 812 });
  await openConsole(page, origin);
  await expect(page.getByRole("link", { name: /Frontend/ })).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("first-project-phone.png"),
  });
  await page.getByRole("link", { name: /Frontend/ }).click();
  await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeChecked();
  await page.getByLabel("Project name").fill("Bakery");
  await expect(page.getByText(/Deployments are paused/)).toBeInViewport({
    ratio: 1,
  });
  const connect = page.getByRole("button", { name: "Connect GitHub" });
  await expect(connect).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("github-prompt.png") });
  await page.getByLabel("Frontend name").fill("Shop");
  await page.getByRole("checkbox", { name: "Backend" }).check();
  await page.route("https://github.com/**", async (route) => {
    const start = new URL(route.request().url());
    const callback = new URL("/connect/github", origin);
    callback.searchParams.set("state", start.searchParams.get("state") ?? "");
    if (start.pathname === "/login/oauth/authorize") {
      expect(start.searchParams.get("redirect_uri")).toBe(
        origin + "/connect/github",
      );
      callback.searchParams.set("code", "fixture-code");
    } else {
      expect(start.pathname).toBe("/apps/console/installations/new");
      callback.searchParams.set("installation_id", "456");
      callback.searchParams.set("setup_action", "install");
    }
    await route.fulfill({ status: 302, headers: { location: callback.href } });
  });
  await connect.click();
  const frontend = page.getByRole("group", { name: "Frontend settings" });
  const backend = page.getByRole("group", { name: "Backend settings" });
  await expect(frontend.getByLabel("Frontend repository")).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByLabel("Project name")).toHaveValue("Bakery");
  await expect(page.getByLabel("Frontend name")).toHaveValue("Shop");
  await expect(page.getByText("@studio", { exact: true })).toBeVisible();
  await frontend.getByLabel("Frontend repository").selectOption("4567");
  await frontend.getByLabel("Source root").fill("web");
  await expect(backend.getByLabel("Backend repository")).toHaveValue("");
  await backend.getByLabel("Backend repository").selectOption("4567");
  await backend.getByLabel("Source root").fill("api");
  await backend.getByLabel("Deployed branch").fill("release/api");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: test.info().outputPath("new-sources.png"),
    fullPage: true,
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.getByRole("region", { name: "Bakery" });
  const api = project.getByRole("group", { name: "Backend", exact: true });
  await expect(api.getByText("release/api")).toBeVisible();
  await expect(api.getByText("api", { exact: true })).toBeVisible();
  await expect(api.getByText("studio/storefront")).toBeVisible();
  await project.getByRole("button", { name: "Source for Shop" }).click();
  await expect(page.getByLabel("Source root")).toHaveValue("web");
  await expect(page.getByLabel("App port")).toHaveValue("3000");
});

test("two repositories stay mapped to the right services regardless of selection order", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_two_repositories";
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_two_repositories','user_two_repositories',457,'completed')`);
  await openConsole(page, origin);
  await page.getByRole("link", { name: /Backend/ }).click();
  await page.getByLabel("Project name").fill("Market");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  const frontend = page.getByLabel("Frontend repository");
  const backend = page.getByLabel("Backend repository");
  await expect(frontend).toBeVisible();
  await frontend.selectOption({ label: "studio/storefront" });
  await expect(backend).toHaveValue("");
  const assignments = page.getByLabel("Repository assignments");
  await expect(assignments).toContainText("No repository");
  await backend.selectOption({ label: "studio/tools" });
  await expect(frontend).toHaveValue("4567");
  await expect(assignments).not.toContainText("No repository");
  await page.getByLabel("Backend name").fill("Orders");
  await page.screenshot({
    path: test.info().outputPath("separate-repositories.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Market" })).toBeVisible();
  await page.reload();
  const site = page.getByRole("group", { name: "Frontend", exact: true });
  const orders = page.getByRole("group", { name: "Orders", exact: true });
  await expect(site.getByText("studio/storefront")).toBeVisible();
  await expect(site.getByText("main", { exact: true })).toBeVisible();
  await expect(orders.getByText("studio/tools")).toBeVisible();
  await expect(orders.getByText("stable", { exact: true })).toBeVisible();
});

test("choosing only a backend repository leaves the frontend unassigned", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_backend_repository";
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_backend_repository','user_backend_repository',456,'completed')`);
  await openConsole(page, origin);
  await page.getByRole("link", { name: /Frontend/ }).click();
  await page.getByLabel("Project name").fill("Workshop");
  await page.getByRole("checkbox", { name: "Backend" }).check();
  await page.getByLabel("Backend repository").selectOption("4567");
  await expect(page.getByLabel("Frontend repository")).toHaveValue("");
  const mapping = page.getByLabel("Repository assignments");
  await expect(mapping.getByRole("definition")).toHaveText([
    "No repository",
    /studio\/storefront/,
  ]);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Workshop" })).toBeVisible();
  await page.reload();
  const frontend = page.getByRole("group", { name: "Frontend", exact: true });
  const backend = page.getByRole("group", { name: "Backend", exact: true });
  await expect(frontend.getByText("Connect repo")).toBeVisible();
  await expect(frontend.getByText("studio/storefront")).toHaveCount(0);
  await expect(backend.getByText("studio/storefront")).toBeVisible();
});

test("an existing GitHub installation can be authorized while adding a backend", async ({
  page,
  consoleApp: { origin, host },
}) => {
  host.identity.id = "user_existing_github";
  await openConsole(page, origin);
  await page.getByRole("link", { name: "Start with an empty project" }).click();
  await page.getByLabel("Project name").fill("Books");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("button", { name: "Add service" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: "Backend" }).check();
  await dialog.getByLabel("Backend name").fill("Search");
  let deny = true;
  await page.route("https://github.com/**", async (route) => {
    const start = new URL(route.request().url());
    expect(start.pathname).toBe("/login/oauth/authorize");
    const callback = new URL("/connect/github", origin);
    callback.searchParams.set("state", start.searchParams.get("state") ?? "");
    if (deny) {
      callback.searchParams.set("error", "access_denied");
    } else {
      callback.searchParams.set("code", "fixture-code");
    }
    await route.fulfill({ status: 302, headers: { location: callback.href } });
  });
  const existing = dialog.getByRole("button", {
    name: "Use existing installation",
  });
  await existing.click();
  await expect(page.getByText(/GitHub access was declined/)).toBeVisible({
    timeout: 15000,
  });
  await page.getByRole("button", { name: "Go back" }).click();
  await expect(dialog.getByLabel("Backend name")).toHaveValue("Search");
  deny = false;
  await existing.click();
  await expect(dialog.getByText("GitHub connected")).toBeVisible({
    timeout: 15000,
  });
  await expect(dialog.getByLabel("Backend name")).toHaveValue("Search");
  await dialog.getByLabel("Backend repository").selectOption("4567");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(
    page.getByRole("group", { name: "Search" }).getByText("studio/storefront"),
  ).toBeVisible();
  await expect(dialog).toBeHidden();
});

test("invalid initial sources leave no partial project or services", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_atomic_source";
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_atomic_source','user_atomic_source',456,'completed')`);
  await openConsole(page, origin);
  const create = (repoId: number) =>
    page.request.post(origin + "/api/trpc/project.create", {
      headers: { Origin: origin },
      data: {
        json: {
          name: "Workshop",
          services: [
            {
              name: "Browser",
              kind: "frontend",
              source: { repoId: 4567, branch: null, rootDirectory: "web" },
            },
            {
              name: "API",
              kind: "backend",
              source: { repoId, branch: "release/api", rootDirectory: "api" },
            },
          ],
        },
      },
    });
  expect((await create(4568)).status()).toBe(403);
  await page.goto(origin + "/projects");
  await expect(page.getByText("No projects yet")).toBeVisible();
  expect((await create(4567)).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Workshop" })).toHaveCount(1);
  await expect(page.getByText("main", { exact: true })).toBeVisible();
  await expect(page.getByText("release/api", { exact: true })).toBeVisible();
  await expect(page.getByText("Not running")).toHaveCount(2);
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
  await expect(dialog.getByLabel("Start command")).toBeHidden();
  await page.screenshot({ path: test.info().outputPath("choose-source.png") });
  const useDefault = dialog.getByLabel("Use default branch");
  await expect(useDefault).toBeChecked();
  await dialog.getByLabel("Source root").fill("apps/site");
  await dialog.getByText("Build and run settings").click();
  await dialog.getByLabel("Install command").fill("npm ci");
  await dialog.getByLabel("Build command").fill("npm run build");
  await dialog.getByLabel("Start command").fill("npm start");
  await dialog.getByLabel("Start command").scrollIntoViewIfNeeded();
  const save = dialog.getByRole("button", { name: "Save source" });
  await expect(save).toBeInViewport({ ratio: 1 });
  const startField = await dialog.getByLabel("Start command").boundingBox();
  const footer = await save.boundingBox();
  expect(startField!.y + startField!.height).toBeLessThan(footer!.y);
  await page.screenshot({
    path: test.info().outputPath("production-source-phone.png"),
  });
  await save.click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(project.getByText("Not running")).toHaveCount(4);
  await expect(project.getByText("main", { exact: true })).toBeVisible();
  await expect(page.getByText("Deployments paused")).toBeVisible();
  await project
    .getByRole("button", { name: "Release status for Frontend" })
    .click();
  await expect(dialog.getByText("Deployments paused")).toBeVisible();
  await expect(
    dialog.getByText(/Your repository and branch are saved/),
  ).toBeVisible();
  await dialog.getByText(/Pending platform checks/).click();
  await expect(
    dialog.getByText(/Verify isolation of management traffic/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Build and run" }),
  ).toHaveCount(0);
  await dialog.getByText(/Pending platform checks/).click();
  await page.screenshot({ path: test.info().outputPath("release-paused.png") });
  await dialog.getByRole("button", { name: "Review source" }).click();
  await expect(repo).toHaveValue("4567");
  await expect(useDefault).toBeChecked();
  await expect(dialog.getByLabel("Source root")).toHaveValue("apps/site");
  await dialog.getByText("Build and run settings").click();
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
    await dialog.getByText("Build and run settings").click();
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
    await dialog.getByText("Build and run settings").click();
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
  await expect(
    page.getByRole("tab", { name: "Import from GitHub" }),
  ).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("new-phone.png") });
  await page.getByLabel("Project name").fill("Market");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByLabel("Frontend name").fill("Storefront");
  await expect(connect).toBeVisible();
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
