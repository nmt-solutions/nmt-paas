import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "taskExecution",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(180_000);

test("the owner sees a queued task run once and can reopen its result", async ({
  page,
  consoleApp,
}) => {
  const { db, host, origin } = consoleApp;
  await seed(db, host, 8000);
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
  await consoleApp.tasks!.resume();
  await expect(runs).toContainText("greet · Running · Version 1", {
    timeout: 20000,
  });
  await expect(runs).toContainText(runId);
  expect(host.workload.vms.size).toBe(1);
  await expect.poll(() => host.releases.assigned.size).toBe(1);
  await expect(runs).toContainText("greet · Succeeded · Version 1", {
    timeout: 25000,
  });
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(1);
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText(runId);
  await expect(runs.getByRole("listitem")).toHaveCount(1);
  await runs.getByText("Result", { exact: true }).click();
  await expect(runs.getByRole("region", { name: "Task result" })).toContainText(
    "Hello, Asha!",
  );
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});
