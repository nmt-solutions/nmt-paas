import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskRetries",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("an owner follows one retry through restart, sees exhaustion and reviews an unsafe interruption", async ({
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
      import {existsSync} from "node:fs";
      export const sync = task({
        id: "sync",
        retry: { safe: true, maxAdditionalAttempts: 1 },
        run() {
          if (existsSync("offline")) throw new Error("Private diagnostic");
          return { rows: 42 };
        }
      });
      export const send = task({id:"send", run(){return "sent"}});`,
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
  await expect(dialog).toContainText("Up to 1 retry");
  await expect(dialog).toContainText("Retries off");

  host.releases.taskDependencyDown = true;
  await button("Run sync").click();
  await button("Submit run").click();
  await expect(latest).toContainText("sync · Queued · Version 1");
  const runId = await latest.locator("code").innerText();
  await tasks!.resume();
  await expect
    .poll(() => host.releases.assigned.size, { timeout: 20000 })
    .toBe(1);
  await tasks!.pause();
  await expect(latest).toContainText("Retry queued", { timeout: 25000 });
  expect(host.workload.vms.size).toBe(0);
  await latest.getByText("Attempt history").click();
  await expect(latest).toContainText("Attempt 1 · Failed");
  const due = await latest.getByText(/^Retry scheduled/).innerText();
  // A release accepted while the queue is paused cannot change this run's
  // implementation. The next version returns a different result.
  const taskPath = "tasks/greet.ts";
  host.releases.files[taskPath] = host.releases.files[taskPath]!.replace(
    "rows: 42",
    "rows: 90",
  );
  const head = "b".repeat(40);
  await consoleApp.setBranchHead(head);
  expect((await pushClient(request, consoleApp)(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await db.exec(`UPDATE "ResourceStarts" SET release=release||'{"compatibilityHold":{"id":"review"}}'::jsonb
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1)`);
  await expect(latest).toContainText("Compatibility review needed");
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(latest).toContainText(runId);
  await expect(latest).toContainText("Compatibility review needed");
  await latest.getByText("Attempt history").click();
  await expect(latest).toContainText(due);
  host.releases.taskDependencyDown = false;
  await refresh();
  await db.exec(`UPDATE "ResourceStarts" SET release=release-'compatibilityHold'
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1)`);
  await tasks!.resume();
  await expect(latest).toContainText("sync · Succeeded · Version 1", {
    timeout: 45000,
  });
  await expect(latest).toContainText("Attempt 2 · Succeeded");
  await expect(latest).toContainText(runId);
  await latest.getByText("Result", { exact: true }).click();
  await expect(
    latest.getByRole("region", { name: "Task result" }),
  ).toContainText("42");
  expect(host.releases.assigned.size).toBe(2);
  expect(host.workload.vms.size).toBe(0);

  host.releases.taskDependencyDown = true;
  await button("Run sync").click();
  await button("Submit run").click();
  await expect(latest).toContainText("Retries exhausted", { timeout: 50000 });
  await expect(latest).toContainText("sync · Failed · Version 2");
  await latest.getByText("Attempt history").click();
  await expect(latest).toContainText("Attempt 1 · Failed");
  await expect(latest).toContainText("Attempt 2 · Failed");
  await expect(dialog).not.toContainText("Private diagnostic");
  expect(host.releases.assigned.size).toBe(4);
  expect(host.workload.vms.size).toBe(0);

  await refresh();
  host.releases.loseTaskReply = true;
  await button("Run send").click();
  await button("Submit run").click();
  await expect(latest).toContainText(
    "Interrupted · Review before running again",
    { timeout: 25000 },
  );
  host.releases.loseTaskReply = false;
  await page.reload();
  await button("Release Reports").click();
  await expect(latest).toContainText("Retries off");
  await latest.getByText("Attempt history").click();
  await expect(latest).toContainText("Attempt 1 · Interrupted");
  await expect(latest).not.toContainText("Retry scheduled");
  await expect(runs.locator(":scope > li")).toHaveCount(3);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(host.releases.assigned.size).toBe(5);
  expect(host.workload.vms.size).toBe(0);
});
