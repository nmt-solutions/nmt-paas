import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "jobs",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(150_000);

test("an owner discovers ordinary tasks in one production service during Apply", async ({
  page,
  request,
  consoleApp,
}) => {
  const { db, host, origin } = consoleApp;
  const refresh = await seed(db, host, 8000);
  const serviceId = crypto.randomUUID();
  const backend = crypto.randomUUID();
  const sibling = crypto.randomUUID();
  const other = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,501,'Shop API','backend','user_capacity'),
            ($2,502,'Other API','backend','user_capacity')`,
    [backend, other],
  );
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,501,'Reports','job','user_capacity'),
            ($2,501,'Shop API','job','user_capacity')`,
    [serviceId, sibling],
  );
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  const fail = "throw new Error('Wrong root')";
  host.releases.files = {
    "tasks/other.ts": fail,
    "apps/api/tasks/node_modules/dependency/index.js": fail,
    "apps/api/tasks/dist/send.js": fail,
    "apps/api/tasks/helpers.js":
      "export const other = {id: 'unrelated', run(){}};",
    "apps/api/tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const greet = task({id:"greet",run: async ({name}: {name:string}) => {
        process.exit(1);
      }});`,
    "apps/api/tasks/daily/summary.js": `import {task} from "@nmt/jobs";
      export default task({id:"summary", retry:{safe:true,maxAdditionalAttempts:3}, resources:{timeoutSeconds:120}, run(){process.exit(1)}});`,
  };
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await dialog.getByLabel("Use default branch").uncheck();
  await dialog.getByLabel("Deployed branch").fill("release/api");
  await dialog.getByLabel("Source root").fill("apps/api");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await button("Publish job image").click({ timeout: 8000 });
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("Job image published", { timeout: 25000 });
  await page.reload();
  await button("Release Reports").click();
  await expect(dialog).toContainText("2 tasks");
  const tasks = dialog.getByRole("region", { name: "Registered tasks" });
  const consumer = tasks.getByRole("checkbox", { name: "Shop API Backend" });
  const otherService = tasks.getByRole("checkbox", { name: "Shop API Job" });
  await expect(consumer).toBeVisible();
  await expect(otherService).toBeVisible();
  const details = tasks.getByText("Source and limits", { exact: true });
  await expect(tasks.getByText(/tasks\/greet\.ts/)).toBeHidden();
  await details.click();
  await expect(tasks.getByText(/tasks\/greet\.ts/)).toBeVisible();
  await expect(dialog).toContainText("tasks/greet.ts");
  await expect(dialog).toContainText("tasks/daily/summary.js");
  await expect(dialog).toContainText("0.5 vCPU");
  await expect(dialog).toContainText("256 MB scratch");
  await expect(dialog).toContainText("120 seconds");
  await expect(dialog).toContainText("Retries off");
  await expect(dialog).toContainText("Up to 3 retries");
  await expect(dialog).toContainText("JSON");
  await expect(dialog).toContainText("256,000");
  await expect(dialog).toContainText("apps/api");
  await expect(dialog).toContainText("release/api");
  await expect(dialog).toContainText("b".repeat(40));
  await page.setViewportSize({ width: 375, height: 812 });
  await expect
    .poll(() =>
      dialog.evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await details.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(host.workload.vms.size).toBe(0);
  const image = host.releases.digest;
  await expect(consumer).toBeVisible();
  await expect(consumer).not.toBeChecked();
  await expect(dialog).not.toContainText("Other API");
  const scope = { serviceId, projectId: 501, requestId: crypto.randomUUID() };
  const view = async () => {
    const response = await page.request.get(
      origin + "/api/trpc/project.releaseStatus",
      {
        params: { input: JSON.stringify({ json: scope }) },
      },
    );
    return (await response.json()).result.data.json.registration;
  };
  const change = (data: object) =>
    page.request.post(origin + "/api/trpc/project.changeTaskSettings", {
      headers: { Origin: origin },
      data: { json: data },
    });
  const first = (await view()).target;
  const grant = { ...first, consumerId: backend, enabled: true };
  expect((await change({ ...grant, consumerId: other })).status()).toBe(404);
  expect(
    (await change({ ...grant, environmentId: crypto.randomUUID() })).status(),
  ).toBe(404);
  await consumer.click();
  await expect(consumer).toBeChecked();
  await expect(consumer).toBeEnabled();
  await page.reload();
  await button("Release Reports").click();
  await expect(consumer).toBeChecked();
  await expect(otherService).not.toBeChecked();
  const size = {
    taskId: "greet",
    catalogVersion: "2026-11-07.3",
    profileId: "small-512",
    storageBytes: 256000000,
  };
  expect((await change({ ...(await view()).target, ...size })).status()).toBe(
    400,
  );
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
  );
  const hardware = dialog.getByLabel("Hardware for greet");
  await expect(hardware).toBeVisible();
  await hardware.selectOption({
    label: "0.5 vCPU · 512 MB · 0.5 CU · 256 MB scratch",
  });
  await expect(hardware.locator("option:checked")).toContainText("512 MB");
  await expect(hardware).toBeEnabled();
  await page.reload();
  await button("Release Reports").click();
  await expect(hardware.locator("option:checked")).toContainText("512 MB");
  await expect(
    dialog.getByLabel("Hardware for summary").locator("option:checked"),
  ).toContainText("256 MB");
  await expect(consumer).toBeChecked();
  await db.exec(
    `UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"='user_capacity'`,
  );
  await expect(dialog).toContainText("Saved size unavailable");
  await hardware.selectOption({
    label: "0.5 vCPU · 256 MB · 0.5 CU · 256 MB scratch",
  });
  await expect(dialog).not.toContainText("Saved size unavailable");
  expect((await change({ ...grant, enabled: false })).status()).toBe(409);
  const revoke = {
    ...(await view()).target,
    consumerId: backend,
    enabled: false,
  };
  await consumer.click();
  await expect(consumer).toBeEnabled();
  await expect(consumer).not.toBeChecked();
  expect((await change({ ...revoke, enabled: true })).status()).toBe(409);
  const stale = {
    ...(await view()).target,
    consumerId: backend,
    enabled: true,
  };
  await button("Close dialog").click();
  await button("Source for Reports").click();
  await dialog.getByLabel("Use default branch").check();
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  expect((await change(stale)).status()).toBe(409);
  await expect(consumer).toHaveCount(0);
  const conflictModule = "apps/api/tasks/conflict.js";
  for (const [definition, problem] of [
    ['{id:"greet",run(){}}', "Duplicate task ID"],
    [
      '{id:"private",run(){},resources:{profileId:"large-8g"}}',
      "Choose available hardware",
    ],
    ['{id:"private",run(){},serialization:"binary"}', "Use JSON"],
    [
      '{id:"private",run(){},retry:{safe:true,maxAdditionalAttempts:4}}',
      "This plan allows up to 3 retries",
    ],
    [
      '{id:"private",run(){},resources:{timeoutSeconds:901}}',
      "900 seconds or less",
    ],
    ['{id:"private",run:1}', "Provide a run function"],
  ] as const) {
    host.releases.files[conflictModule] =
      `import {task} from "@nmt/jobs"; export default task(${definition})`;
    await dialog.getByLabel("Force apply").check();
    await button("Publish job image").click();
    await expect(dialog).toContainText(problem, { timeout: 25000 });
    await expect(status).toHaveText("Build failed");
    await page.reload();
    await button("Release Reports").click();
    await expect(dialog).toContainText(problem);
    await expect(dialog).toContainText("tasks/conflict.js");
    await expect(dialog).toContainText("tasks/greet.ts");
    await expect(dialog).toContainText("2 tasks");
    await expect(dialog).toContainText("bbbbbbbb");
    expect(host.releases.sentManifest).toBe(false);
    expect(host.releases.digest).toBe(image);
    expect(host.workload.vms.size).toBe(0);
  }
  // A subsequent signed push discovers another ordinary export without
  // requiring a hardware save, a manifest or a registration request.
  await refresh();
  host.releases.files[conflictModule] =
    'import {task} from "@nmt/jobs";export const next = task({id:"next",run(){process.exit(1)}})';
  const commit = "c".repeat(40);
  await consoleApp.setBranchHead(commit);
  const push = pushClient(request, consoleApp);
  expect((await push(commit)).status()).toBe(202);
  await expect(dialog).toContainText(commit, { timeout: 8000 });
  await expect(status).toHaveText("Job image published", { timeout: 25000 });
  await expect(dialog).toContainText("3 tasks");
  await expect(consumer).not.toBeChecked();
  await expect(dialog).not.toContainText("Provide a run function");
  expect(host.workload.vms.size).toBe(0);

  const successful = host.releases.digest;
  host.releases.afterBlobCheck = async () => {
    await db.exec(
      `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
    );
  };
  await dialog.getByLabel("Force apply").check();
  await button("Publish job image").click();
  await expect(dialog).toContainText("Build access changed", {
    timeout: 18000,
  });
  expect(host.releases.sentManifest).toBe(false);
  expect(host.releases.digest).toBe(successful);
  await expect(dialog).toContainText("3 tasks");
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
  await expect(dialog).toContainText("Release status unavailable");
  await expect(dialog).not.toContainText("tasks/greet.ts");
  expect((await change(stale)).status()).toBe(404);
});
