import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskHooks",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("the owner sees independent failure and cancellation hooks through holds and restart", async ({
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
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const report = task({
        id: "report",
        run() { throw new Error("Private diagnostic"); },
        onFailure: {run() {}},
        onCancel: {run() { throw new Error("Private diagnostic"); }}
      });`,
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const latest = runs.locator(":scope > li").first();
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
  await expect(dialog).toContainText("Failure hook");
  await button("Run report").click();
  await button("Submit run").click();
  await expect(latest).toContainText("report · Queued");
  await tasks!.resume();
  await expect(latest).toContainText("report · Failed", { timeout: 25000 });
  await expect(latest).toContainText("Failure hook · Succeeded", {
    timeout: 45000,
  });
  await page.reload();
  await button("Release Reports").click();
  await expect(latest).toContainText("report · Failed · Version 1");
  await expect(latest).toContainText("Failure hook · Succeeded");
  expect(host.releases.assigned.size).toBe(2);
  expect(host.workload.vms.size).toBe(0);

  await tasks!.pause();
  await button("Run report").click();
  await button("Submit run").click();
  await expect(latest).toContainText("report · Queued");
  const id = await latest.locator("code").innerText();
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await latest.getByRole("button", { name: "Cancel run" }).click();
  await expect(latest).toContainText("report · Cancelled");
  await expect(latest).toContainText("Cancellation hook · Queued");
  await expect(latest).toContainText("Compute allowance used up");

  // Advance only the disposable transport clock. Observe a delivery
  // complete under each hold, with no guest or assignment.
  async function deliverWhileHeld() {
    await tasks!.drain();
    await db.query(
      'UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1',
      [id],
    );
    await expect.poll(async () => !!(await tasks!.getJob(id))).toBe(true);
    await tasks!.resume();
    await expect.poll(async () => !!(await tasks!.getJob(id))).toBe(false);
    await tasks!.pause();
    expect(host.releases.assigned.size).toBe(2);
    expect(host.workload.vms.size).toBe(0);
  }
  await deliverWhileHeld();
  await db.exec(`UPDATE "ResourceStarts" SET release=release||'{"compatibilityHold":{"id":"review"}}'::jsonb
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1);
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"='user_capacity'`);
  await expect(latest).toContainText("Compatibility review needed");
  await deliverWhileHeld();

  // Version two would succeed. Recovery must still invoke version one.
  await refresh();
  host.releases.files["tasks/greet.ts"] = `import {task} from "@nmt/jobs";
    export const report = task({id:"report",run(){return 1},onCancel:{run(){}}});`;
  const head = "b".repeat(40);
  await consoleApp.setBranchHead(head);
  expect((await pushClient(request, consoleApp)(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(latest).toContainText(id);
  await expect(latest).toContainText("Compatibility review needed");
  await refresh();
  await db.exec(`UPDATE "ResourceStarts" SET release=release-'compatibilityHold'
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1)`);
  await tasks!.resume();
  await expect(latest).toContainText("Cancellation hook · Failed", {
    timeout: 55000,
  });
  await page.reload();
  await button("Release Reports").click();
  await expect(latest).toContainText("report · Cancelled · Version 1");
  await expect(latest).toContainText("Cancellation hook · Failed");
  await latest.getByText("Hook history").click();
  await expect(latest).toContainText("Attempt 1 · Failed");
  await expect(latest).toContainText("Hardware released");
  await expect(dialog).not.toContainText("Private diagnostic");
  expect(host.releases.assigned.size).toBe(3);
  expect(host.workload.vms.size).toBe(0);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});
