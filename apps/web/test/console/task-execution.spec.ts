import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskExecution",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("a job release lets running work finish and holds queued starts across restart", async ({
  page,
  request,
  consoleApp,
}) => {
  const { db, host, origin, tasks } = consoleApp;
  const refresh = await seed(db, host, 8000);
  const serviceId = crypto.randomUUID();
  const backend = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,501,'Reports','job','user_capacity'),
            ($2,501,'Store API','backend','user_capacity')`,
    [serviceId, backend],
  );
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  host.releases.files = {
    "tasks/greet.ts":
      'import {task} from "@nmt/jobs"; export const greet = task({id:"greet",async run({name}){return {message:"Hello, "+name+"!"}}})',
  };

  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 25000,
  });

  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const submit = button("Submit run");
  await button("Run greet").click({ timeout: 5000 });
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  await submit.click();
  await expect(runs).toContainText("greet · Queued · Version 1");
  const runId = await runs.locator("code").innerText();
  const rows = runs.locator(":scope > li");
  const active = rows.filter({ hasText: runId });
  host.releases.deferTaskResults = true;
  await tasks!.resume();
  await expect(runs).toContainText("greet · Running · Version 1", {
    timeout: 20000,
  });
  await expect(runs).toContainText(runId);
  expect(host.workload.vms.size).toBe(1);
  await expect.poll(() => host.releases.assigned.size).toBe(1);
  await tasks!.pause();
  await button("New run").click();
  await submit.click();
  await expect(rows).toHaveCount(2);
  const queuedId = await rows.first().locator("code").innerText();
  const queued = rows.filter({ hasText: queuedId });
  const deadline = await queued.getByText(/^Deadline/).innerText();
  await expect.poll(async () => !!(await tasks!.getJob(queuedId))).toBe(true);

  host.releases.files["tasks/greet.ts"] = host.releases.files[
    "tasks/greet.ts"
  ]!.replace("Hello", "Welcome");
  const head = "b".repeat(40);
  await consoleApp.setBranchHead(head);
  expect((await pushClient(request, consoleApp)(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await expect(active).toContainText("greet · Running · Version 1");
  await expect(active).not.toContainText("Compatibility review needed");
  host.releases.deferTaskResults = false;
  await expect(active).toContainText("greet · Succeeded · Version 1", {
    timeout: 25000,
  });
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(1);
  await expect(queued).toContainText("greet · Paused · Version 1");
  await expect(queued).toContainText("Compatibility review needed");
  await expect(dialog).toContainText("Version 2 was published");
  expect(consoleApp.artifacts!.objects.size).toBe(1);
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(rows).toHaveCount(2);
  await expect(queued).toContainText(deadline);
  await expect(queued).toContainText("Compatibility review needed");
  await expect(dialog).toContainText("Version 2 was published");
  // A spent month hides new downloads without changing the run, its
  // retained private result, or the independent compatibility decision.
  await db.query(
    `INSERT INTO "PublicTransfers"
    ("ownerId","monthStart","serviceId","environmentId",bytes,"releasedAt")
    SELECT "userId",date_trunc('month',now() at time zone 'UTC')::date,$1,
      "productionEnvironmentId",5000000000,now() FROM "Projects" WHERE id=501`,
    [serviceId],
  );
  await active.getByText("Result", { exact: true }).click();
  await expect(
    active.getByRole("region", { name: "Task result" }),
  ).toContainText("Monthly transfer limit reached");
  await expect(queued).toContainText("Compatibility review needed");
  await active.getByText("Result", { exact: true }).click();
  await db.query(
    `UPDATE "PublicTransfers" SET "monthStart"="monthStart"-interval '1 month' WHERE "serviceId"=$1`,
    [serviceId],
  );
  await active.getByText("Result", { exact: true }).click();
  await expect(
    active.getByRole("region", { name: "Task result" }),
  ).toContainText("Hello, Asha!");
  await refresh();
  await tasks!.resume();
  await expect.poll(async () => !!(await tasks!.getJob(queuedId))).toBe(false);
  await button("Run greet").click();
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  await submit.click();
  const latest = rows.first();
  await expect(latest).toContainText("greet · Succeeded · Version 2", {
    timeout: 45000,
  });
  await latest.getByText("Result", { exact: true }).click();
  await expect(
    latest.getByRole("region", { name: "Task result" }),
  ).toContainText("Welcome, Asha!");
  await expect(queued).toContainText("greet · Paused · Version 1");
  await expect(queued).toContainText(deadline);
  expect(host.releases.assigned.size).toBe(2);
  expect(host.workload.vms.size).toBe(0);
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog.getByText("Release history", { exact: true }).click();
  const history = dialog.getByRole("list", { name: "Job releases" });
  await history.getByText(/^Version 1 ·/).click();
  await expect(history).toContainText("Version 2 was published");
  await expect(button("Resume version 1")).toBeDisabled();
  await dialog.getByLabel("I reviewed version 1 for production").check();
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await button("Resume version 1").click();
  await expect(history).not.toContainText("On hold");
  await expect(queued).toContainText("greet · Succeeded · Version 1", {
    timeout: 55000,
  });
  await queued.getByText("Result", { exact: true }).click();
  await expect(
    queued.getByRole("region", { name: "Task result" }),
  ).toContainText("Hello, Asha!");
  expect(consoleApp.artifacts!.objects.size).toBe(3);
  expect(host.releases.assigned.size).toBe(3);
  expect(host.workload.vms.size).toBe(0);
});
