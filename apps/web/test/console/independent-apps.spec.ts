import { expect, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { hostedFixture } from "./hosted-fixture";

test.use({
  integrations: "apps",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test.setTimeout(180000);

let refreshCapacity: () => Promise<void>;
test.beforeAll(async ({ consoleApp: { db, host } }) => {
  refreshCapacity = await seed(db, host, 8000);
  await db.exec(
    `SELECT setval(pg_get_serial_sequence('"Projects"', 'id'), 10000)`,
  );
});

test.beforeEach(async ({ consoleApp: { db, host } }) => {
  const owner = "user_" + randomUUID();
  host.identity.id = owner;
  await db.query(
    `INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
     VALUES ($1,$1,456,'completed')`,
    [owner],
  );
  await db.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Starter')`,
    [owner],
  );
});

const web = {
  kind: "Frontend",
  name: "Web",
  root: "apps/web",
  port: 3100,
  commit: "a".repeat(40),
  profile: "free-256",
  script: "web",
};
const api = {
  kind: "Backend",
  name: "API",
  root: "apps/api",
  port: 8100,
  commit: "b".repeat(40),
  profile: "standard-1g",
  script: "api",
};
type App = typeof web;

function projects(page: Page, origin: string) {
  const dialog = page.getByRole("dialog");
  const project = page.getByRole("region", { name: "Market" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const close = () => button("Close dialog").click();

  async function create(...apps: App[]) {
    await openConsole(page, origin);
    await page.getByRole("link", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Market");
    for (const app of apps) {
      await page.getByRole("checkbox", { name: app.kind }).check();
      await page.getByLabel(app.kind + " name").fill(app.name);
    }
    await button("Create project").click();
    await expect(
      project.getByRole("button", { name: /^Hardware for / }),
    ).toHaveCount(apps.length, { timeout: 15000 });
  }

  async function configure(app: App, domain = app.script + ".market.test") {
    await button("Source for " + app.name).click();
    await dialog.getByLabel("GitHub repository").selectOption("4567");
    if (app.kind === "Backend") {
      await dialog.getByLabel("Use default branch").uncheck();
      await dialog.getByLabel("Deployed branch").fill("release/api");
    }
    await dialog.getByLabel("Source root").fill(app.root);
    await dialog.getByText("Build and run settings").click();
    await dialog
      .getByLabel("Install command")
      .fill("npm ci --workspace " + app.script);
    await dialog
      .getByLabel("Build command")
      .fill("npm run build:" + app.script);
    await dialog.getByLabel("Start command").fill("node " + app.script + ".js");
    await expect(dialog.getByLabel("App port")).toHaveValue(
      app.kind === "Frontend" ? "3000" : "8080",
    );
    await dialog.getByLabel("App port").fill(String(app.port));
    await button("Save source").click();
    await expect(dialog).toBeHidden();
    await button("Hardware for " + app.name).click();
    await dialog.getByLabel("CPU and memory").selectOption(app.profile);
    await button("Save hardware").click();
    await button("Secrets for " + app.name).click();
    const token = randomUUID();
    await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
    await dialog.getByLabel("Used by").selectOption("build");
    await dialog.getByLabel("Secret value").fill(token);
    await button("Save secret").click();
    await expect(button("Check INSTALL_TOKEN")).toBeVisible();
    await close();
    await button("Domains for " + app.name).click();
    await dialog.getByLabel("Domain name").fill(domain);
    await button("Add domain").click();
    await expect(dialog.getByRole("status")).toHaveText(
      "Awaiting verification",
    );
    await close();
    return createHash("sha256").update(token).digest("hex");
  }

  async function deploy(app: App) {
    await refreshCapacity();
    await button("Release " + app.name).click();
    await button("Build and run").click();
    await expect(dialog.getByRole("status")).toHaveText("Running", {
      timeout: 30000,
    });
    await close();
  }

  async function checkSaved(app: App) {
    await button("Source for " + app.name).click();
    await expect(dialog.getByLabel("GitHub repository")).toHaveValue("4567");
    await expect(dialog.getByLabel("Source root")).toHaveValue(app.root);
    await dialog.getByText("Build and run settings").click();
    await expect(dialog.getByLabel("Install command")).toHaveValue(
      "npm ci --workspace " + app.script,
    );
    await expect(dialog.getByLabel("Build command")).toHaveValue(
      "npm run build:" + app.script,
    );
    await expect(dialog.getByLabel("Start command")).toHaveValue(
      "node " + app.script + ".js",
    );
    await expect(dialog.getByLabel("App port")).toHaveValue(String(app.port));
    if (app.kind === "Backend") {
      await expect(dialog.getByLabel("Deployed branch")).toHaveValue(
        "release/api",
      );
    } else {
      await expect(dialog.getByLabel("Use default branch")).toBeChecked();
    }
    await close();
    await button("Domains for " + app.name).click();
    await expect(dialog.getByText(/^(web|api)\.market\.test$/)).toHaveText(
      app.script + ".market.test",
    );
    await expect(button("Verify")).toBeDisabled();
    await close();
    await button("Secrets for " + app.name).click();
    await button("Check INSTALL_TOKEN").click();
    await expect(dialog.getByText("Version 1 verified")).toBeVisible();
    await close();
    await button("Hardware for " + app.name).click();
    await expect(dialog).toContainText(
      app.profile === "standard-1g" ? "1 vCPU · 1 GB" : "0.5 vCPU · 256 MB",
    );
    await close();
  }

  return {
    create,
    configure,
    deploy,
    button,
    dialog,
    close,
    project,
    checkSaved,
  };
}

test("a frontend-only project serves its selected root and keeps its port until the next release", async ({
  page,
  channel,
  consoleApp: { db, host, origin, databaseURL, activation },
}) => {
  const { create, configure, deploy, button, dialog, close, project } =
    projects(page, origin);
  await create(web);
  await page.setViewportSize({ width: 375, height: 812 });
  const domain = "shop.customer.test";
  const digest = await configure(web, domain);
  await page.reload();
  await button("Source for Web").click();
  await expect(dialog.getByLabel("App port")).toHaveValue("3100");
  await close();
  await deploy(web);
  expect(host.releases.inputMatches(digest)).toBe(true);
  const guest = [...host.workload.vms.values()].find(
    (vm) => vm.workload === "frontend",
  )!;
  expect(guest.release!.port).toBe(3100);
  const url = host.releases.url + "?service=" + guest.serviceId;
  expect(await (await page.request.get(url)).text()).toBe("Web at aaaaaaaa");

  // Use local HTTPS and a synthetic verified claim. DNS verification has
  // its own journey. Only the serving guest may use this attachment.
  await db.query(
    `INSERT INTO "DomainNames" (domain,"serviceDomainId","verifiedAt")
     SELECT domain,id,now() FROM "ServiceDomains"
     WHERE domain=$1 AND "serviceId"=$2`,
    [domain, guest.serviceId],
  );
  await using cleanup = new AsyncDisposableStack();
  const attachment = {
    executionId: guest.executionId,
    generation: guest.generation,
    releaseId: guest.release!.id,
    image: guest.release!.image!,
  };
  const hosted = await hostedFixture(
    cleanup,
    databaseURL,
    activation,
    {
      projectId: guest.projectId,
      serviceId: guest.serviceId,
      ownerId: guest.ownerId,
      environmentId: guest.environmentId,
      port: web.port,
      guest: attachment,
    },
    channel,
    host.releases.productionTarget,
  );
  const visit = async () =>
    (await hosted.page.goto("https://" + domain + "/stock"))?.status();
  expect(await visit()).toBe(200);
  attachment.generation++;
  expect(await visit()).toBe(404);
  attachment.generation = guest.generation;
  const target = {
    projectId: guest.projectId,
    serviceId: guest.serviceId,
    requestId: randomUUID(),
  };
  const review = await page.request.get(
    origin + "/api/trpc/project.releaseStatus",
    {
      params: { input: JSON.stringify({ json: target }) },
    },
  );
  expect(review.ok()).toBe(true);
  const { selection, proposal } = (await review.json()).result.data.json;
  await button("Source for Web").click();
  await dialog.getByLabel("App port").fill("3200");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(
    project.getByRole("button", { name: /^Hardware for / }),
  ).toHaveCount(1);
  await button("Source for Web").click();
  await expect(dialog.getByLabel("App port")).toHaveValue("3200");
  await close();
  expect(await visit()).toBe(200);
  hosted.target.port = 3200;
  expect(await visit()).toBe(404);
  hosted.target.port = web.port;
  const stale = await page.request.post(
    origin + "/api/trpc/project.requestRelease",
    {
      headers: { Origin: origin },
      data: {
        json: {
          ...target,
          selection,
          decision: proposal.decision,
          review: proposal.review,
        },
      },
    },
  );
  expect(stale.status()).toBe(409);
  expect(await (await page.request.get(url)).text()).toBe("Web at aaaaaaaa");
  await button("Release Web").click();
  await expect(dialog).toContainText("Serving aaaaaaaa · Port 3100");
  await expect(button("Build and replace")).toBeDisabled();
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  expect((await page.request.get(url)).status()).toBe(503);
  expect(await visit()).toBe(404);
  expect(hosted.accepted.filter((path) => path === "/stock")).toHaveLength(2);
  await expect(dialog.getByText("Service log")).toBeVisible();
  await close();
  // Age only the stopped guest. Build history has its own retention window.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{confirmedAt}','1')
     WHERE "serviceId"=$1 AND workload='frontend' AND state='released'`,
    [guest.serviceId],
  );
  await page.reload();
  await button("Release Web").click();
  await expect(dialog.getByText("Build log")).toBeVisible();
  await expect(dialog.getByText("Service log")).toHaveCount(0);
});

test("replacing the frontend and stopping the backend preserve the other service", async ({
  page,
  consoleApp: { db, host, origin, setBranchHead },
}) => {
  // Two Free guests and a third build fit the measured pool and cache.
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    host.identity.id,
  ]);
  const smallApi = { ...api, profile: "free-256" };
  const {
    create,
    configure,
    deploy,
    button,
    dialog,
    close,
    project,
    checkSaved,
  } = projects(page, origin);
  await create(web, smallApi);
  const webInput = await configure(web);
  const apiInput = await configure(smallApi);
  await deploy(web);
  expect(host.releases.inputMatches(webInput)).toBe(true);
  await deploy(smallApi);
  expect(host.releases.inputMatches(apiInput)).toBe(true);
  const guest = (kind: string) =>
    [...host.workload.vms.values()].find((vm) => vm.workload === kind)!;
  const frontend = guest("frontend");
  const backend = guest("backend");
  expect(frontend.cpuMillicores).toBe(500);
  expect(backend.cpuMillicores).toBe(500);
  const webUrl = host.releases.url + "?service=" + frontend.serviceId;
  const apiUrl = host.releases.url + "?service=" + backend.serviceId;
  const result = async (url: string) => (await page.request.get(url)).text();
  expect(await result(webUrl)).toBe("Web at aaaaaaaa");
  expect(await result(apiUrl)).toBe("API at bbbbbbbb");
  const marker = randomUUID();
  expect(
    (
      await page.request.post(apiUrl + "&data", {
        data: JSON.stringify(marker),
      })
    ).ok(),
  ).toBe(true);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  const webRow = project.getByRole("group", { name: "Web", exact: true });
  const apiRow = project.getByRole("group", { name: "API", exact: true });
  await expect(project.getByText("Running", { exact: true })).toHaveCount(2);
  await checkSaved(web);
  await checkSaved(smallApi);
  const next = "d".repeat(40);
  await setBranchHead(next);
  await button("Source for Web").click();
  await dialog.getByLabel("App port").fill("3300");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await expect(webRow).toContainText("aaaaaaaa · Port 3100");
  await expect(apiRow).toContainText("bbbbbbbb · Port 8100");
  await refreshCapacity();
  host.releases.starting = next;
  await button("Release Web").click();
  await dialog.getByLabel("I reviewed this change").check();
  await button("Build and replace").click();
  await expect(dialog.getByRole("status")).toHaveText("Checking readiness", {
    timeout: 30000,
  });
  expect(await result(webUrl)).toBe("Web at aaaaaaaa");
  expect(await result(apiUrl)).toBe("API at bbbbbbbb");
  host.releases.starting = "";
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 30000,
  });
  await close();
  await page.reload();
  await expect(webRow).toContainText("dddddddd · Port 3300");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await result(webUrl)).toBe("Web at dddddddd");
  expect(guest("frontend").release!.port).toBe(3300);
  expect(host.releases.inputMatches(webInput)).toBe(true);
  await checkSaved(smallApi);
  expect(guest("backend").executionId).toBe(backend.executionId);
  expect(await result(apiUrl + "&data")).toBe(marker);
  expect(await result(apiUrl)).toBe("API at bbbbbbbb");
  await button("Release API").click();
  await dialog.getByText("Service log").click();
  await dialog.getByText("Build log").click();
  await expect(dialog.getByRole("list", { name: "Service log" })).toContainText(
    "bbbbbbbb · Port 8100 · Serving",
  );
  await expect(dialog.locator("pre")).toContainText(api.commit);
  await expect(dialog).not.toContainText("dddddddd");
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  await close();
  await page.reload();
  await expect(apiRow).toContainText("Stopped");
  await expect(webRow).toContainText("Running");
  await checkSaved({ ...web, port: 3300 });
  expect((await page.request.get(apiUrl)).status()).toBe(503);
  expect(await result(webUrl)).toBe("Web at dddddddd");
  await button("Release Web").click();
  await dialog.getByText("Service log").click();
  await dialog.getByText("Build log").click();
  await expect(dialog.locator("pre")).toContainText(next);
  await expect(dialog).not.toContainText("bbbbbbbb");
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  await setBranchHead(web.commit);
});

test("a capacity wait leaves two different app sizes and both serving versions in place", async ({
  page,
  consoleApp: { host, origin },
}) => {
  const { create, configure, deploy, button, dialog, close, checkSaved } =
    projects(page, origin);
  await create(web, api);
  await configure(web);
  await configure(api);
  await deploy(web);
  await deploy(api);
  const guests = [...host.workload.vms.values()];
  const frontend = guests.find((vm) => vm.workload === "frontend")!;
  const backend = guests.find((vm) => vm.workload === "backend")!;
  expect(frontend.cpuMillicores).toBe(500);
  expect(backend.cpuMillicores).toBe(1000);
  const result = async (id: string) =>
    (await page.request.get(host.releases.url + "?service=" + id)).text();
  await refreshCapacity();
  await button("Release Web").click();
  await button("Build and replace").click();
  // Three 8 GB Starter image holds exceed the 20 GB node cache.
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  expect(await result(frontend.serviceId)).toBe("Web at aaaaaaaa");
  expect(await result(backend.serviceId)).toBe("API at bbbbbbbb");
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  await close();
  await page.reload();
  await checkSaved(web);
  await checkSaved(api);
  await button("Release Web").click();
  await button("Stop service").click();
  await expect(dialog.getByText("Service stopped")).toBeVisible();
  await close();
  expect(await result(backend.serviceId)).toBe("API at bbbbbbbb");
  expect([...host.workload.vms.keys()]).toEqual([backend.executionId]);
  await button("Release API").click();
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
});

test("a backend-only project separates the serving app and its log from the next release", async ({
  page,
  consoleApp: { host, origin },
}) => {
  const { create, configure, deploy, button, dialog, close, project } =
    projects(page, origin);
  // Load the signed-out tab before this browser has an owner session.
  const nextTab = await page.context().newPage();
  await nextTab.goto(origin);
  await page.bringToFront();
  await create(api);
  const digest = await configure(api);
  await deploy(api);
  expect(host.releases.inputMatches(digest)).toBe(true);
  const guest = [...host.workload.vms.values()].find(
    (vm) => vm.workload === "backend",
  )!;
  expect(guest.release!.port).toBe(8100);
  const url = host.releases.url + "?service=" + guest.serviceId;
  expect(await (await page.request.get(url)).text()).toBe("API at bbbbbbbb");
  await button("Source for API").click();
  await dialog.getByLabel("Use default branch").check();
  await dialog.getByLabel("App port").fill("8200");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(
    project.getByRole("button", { name: /^Hardware for / }),
  ).toHaveCount(1);
  await expect(project.getByText("Running", { exact: true })).toBeVisible();
  await button("Release API").click();
  await expect(dialog).toContainText("Serving bbbbbbbb · Port 8100");
  await expect(dialog).toContainText("main · Port 8200");
  await dialog.getByText("Service log").click();
  const log = dialog.getByRole("list", { name: "Service log" });
  await expect(log).toContainText("bbbbbbbb · Port 8100 · Serving");
  await expect(log).not.toContainText("aaaaaaaa");
  await dialog.getByText("Build log").click();
  await expect(dialog.locator("pre")).toContainText(
    "Requested commit " + api.commit,
  );
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  await close();
  await page.reload();
  await expect(project.getByText("Stopped", { exact: true })).toBeVisible();
  await button("Release API").click();
  await dialog.getByText("Service log").click();
  await expect(log).toContainText("bbbbbbbb · Port 8100 · Stopped");
  await expect(log).not.toContainText("Serving");
  expect((await page.request.get(url)).status()).toBe(503);
  await refreshCapacity();
  await button("Start service").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 15000,
  });
  await expect(log).toContainText("bbbbbbbb · Port 8100 · Serving");
  expect(await (await page.request.get(url)).text()).toBe("API at bbbbbbbb");
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");

  try {
    host.identity.id = "user_other";
    await nextTab.getByRole("link", { name: "Log in" }).first().click();
    await expect(
      nextTab.getByRole("link", { name: "Open console" }),
    ).toBeVisible({ timeout: 15000 });
    await page.bringToFront();
    await expect(
      page.getByRole("heading", { name: "Private project" }),
    ).toBeVisible({ timeout: 10000 });
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(
      /Market|bbbbbbbb|8100/,
    );
    const statuses = await page.request.get(
      origin + "/api/trpc/project.appStatuses",
    );
    expect((await statuses.json()).result.data.json).toEqual({});
    const target = {
      projectId: guest.projectId,
      serviceId: guest.serviceId,
      requestId: guest.release!.id,
    };
    const denied = await page.request.get(
      origin + "/api/trpc/project.releaseStatus",
      {
        params: { input: JSON.stringify({ json: target }) },
      },
    );
    expect(denied.status()).toBe(404);
    expect((await denied.text()).includes(api.commit)).toBe(false);
  } finally {
    await nextTab.close();
  }
});
