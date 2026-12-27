import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskSchedules",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("a scheduled task runs once per eligible minute across release, quota and worker restart", async ({
  page,
  request,
  consoleApp,
}) => {
  const { db, host, origin, tasks } = consoleApp;
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity');`);
  const moveTo = (minute: number) =>
    db.exec(`
    CREATE OR REPLACE FUNCTION "scheduleTime"() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT date_trunc('month',now(),'UTC') +
    interval '10 hours ${minute} minutes 20 seconds' $$`);
  await moveTo(0);
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const greet = task({id:"greet",run({name}){return "Hello " + name}});`,
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const rows = runs.locator(":scope > li");
  const latest = rows.first();
  const schedules = dialog.getByRole("list", { name: "Schedules" });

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

  await button("Schedule greet").click({ timeout: 5000 });
  await dialog.getByLabel("Every (minutes)").fill("1");
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  const submitted = page.waitForRequest("**/api/jobs/schedules");
  await button("Save schedule").click();
  await expect(schedules).toContainText("greet · Every minute");
  await expect(schedules).toContainText("10:01 UTC");
  const input = (await submitted).postDataJSON();
  const url = origin + "/api/jobs/schedules";
  const headers = { Origin: origin };
  expect((await request.post(url, { data: input })).status()).toBe(403);
  expect((await request.post(url, { headers, data: input })).status()).toBe(
    401,
  );
  for (const invalid of [
    { intervalMinutes: 0.5 },
    { nextAt: "2026-01-01" },
    { ownerId: "user_other" },
    { scheduleId: crypto.randomUUID() },
  ]) {
    const response = await page.request.post(url, {
      headers,
      data: { ...input, ...invalid },
    });
    expect(response.status()).toBe(400);
  }
  const replay = await page.request.post(url, { headers, data: input });
  expect(replay.status()).toBe(201);
  await expect(schedules.getByRole("listitem")).toHaveCount(1);
  await expect(rows).toHaveCount(0);
  await moveTo(1);
  await expect(latest).toContainText("greet · Queued · Version 1", {
    timeout: 15000,
  });
  await expect(latest).toContainText("10:01 UTC");
  const runId = await latest.locator("code").innerText();
  const deadline = await latest.getByText(/^Deadline/).innerText();

  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(schedules).toContainText("10:02 UTC");
  await expect(rows).toHaveCount(1);
  await expect(latest).toContainText(runId);
  await expect(latest).toContainText(deadline);
  await refresh();
  await tasks!.resume();
  await expect(latest).toContainText("Succeeded · Version 1", {
    timeout: 45000,
  });
  await latest.getByText("Result", { exact: true }).click();
  await expect(
    latest.getByRole("region", { name: "Task result" }),
  ).toContainText("Hello Asha");

  host.releases.files["tasks/greet.ts"] = host.releases.files[
    "tasks/greet.ts"
  ]!.replace("Hello", "Welcome");
  const head = "b".repeat(40);
  await consoleApp.setBranchHead(head);
  const push = pushClient(request, {
    origin: restarted,
    webhookSecret: consoleApp.webhookSecret,
  });
  expect((await push(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });

  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await moveTo(2);
  await expect(schedules).toContainText("Skipped · Compute allowance used up", {
    timeout: 15000,
  });
  await moveTo(7);
  await expect(schedules).toContainText("10:08 UTC", { timeout: 15000 });
  await moveTo(9);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0
    WHERE "ownerId"='user_capacity'`);
  await expect(schedules).toContainText("10:10 UTC", { timeout: 15000 });
  await expect(rows).toHaveCount(1);
  expect(host.releases.assigned.size).toBe(1);

  await refresh();
  await moveTo(10);
  await expect(latest).toContainText("Succeeded · Version 2", {
    timeout: 45000,
  });
  await expect(latest).toContainText("10:10 UTC");
  await latest.getByText("Result", { exact: true }).click();
  await expect(
    latest.getByRole("region", { name: "Task result" }),
  ).toContainText("Welcome Asha");
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText(runId);
  await expect(rows.last()).toContainText("Version 1");
  expect(host.releases.assigned.size).toBe(2);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await button("Remove schedule for greet").click();
  await expect(schedules).toBeHidden();
  const delayedSave = await page.request.post(
    restarted + "/api/jobs/schedules",
    {
      headers: { Origin: restarted },
      data: input,
    },
  );
  expect(delayedSave.status()).toBe(409);
  expect((await delayedSave.json()).message).toContain(
    "This schedule was removed",
  );
  await page.reload();
  await button("Release Reports").click();
  await expect(rows).toHaveCount(2);
  await expect(schedules).toBeHidden();
});
