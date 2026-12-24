import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskCheckpoints",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("a released wait costs no runtime CU and the restarted handler receives its checkpoint", async ({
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
    "tasks/greet.ts": `import { task } from "@nmt/jobs";
      export const sync = task({
        id: "sync",
        run({ name }, { checkpoint, waitFor }) {
          if (!checkpoint) return waitFor(3, { page: 2 });
          return { name, rows: checkpoint.page * 21 };
        }
      });`,
  };
  const usage = async () => {
    const result = await db.query<{ used: string }>(
      `SELECT sum("usedMilliCuMs")::text AS used FROM "MonthlyComputeGrants"
       WHERE "ownerId"='user_capacity'`,
    );
    return Number(result.rows[0]!.used);
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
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
  const baseline = await usage();
  await button("Run sync").click();
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  await button("Submit run").click();
  await expect(runs).toContainText("sync · Queued · Version 1");
  const id = await runs.locator("code").innerText();
  const deadline = await runs.getByText(/^Deadline/).innerText();
  await tasks!.resume();
  await expect(runs).toContainText("sync · Running · Version 1", {
    timeout: 20000,
  });
  await tasks!.pause();
  expect(host.workload.vms.size).toBe(1);
  const [first] = host.workload.vms.keys();
  await expect(runs).toContainText("sync · Waiting · Version 1", {
    timeout: 25000,
  });
  await expect(runs).toContainText("Hardware released");
  expect(host.workload.vms.size).toBe(0);
  const stopped = await usage();
  expect(stopped).toBeGreaterThan(baseline);
  expect(stopped - baseline).toBe(500 * host.workload.durations.get(first!)!);
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(runs).toContainText(id);
  await expect(runs).toContainText(deadline);
  await runs.getByText("Checkpoint", { exact: true }).click();
  await expect(
    runs.getByRole("region", { name: "Task checkpoint" }),
  ).toContainText('{"page":2}');
  expect(await usage()).toBe(stopped);
  expect(host.releases.assigned.size).toBe(1);
  // Publish different code while delivery is paused. Only the original
  // export can turn the saved page into 42 rows.
  await refresh();
  const path = "tasks/greet.ts";
  host.releases.files[path] = host.releases.files[path]!.replace(
    "* 21",
    "* 99",
  );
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
  await db.exec(`UPDATE "ResourceStarts" SET release=release||'{"compatibilityHold":{"id":"review"}}'::jsonb
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1)`);
  await expect(runs).toContainText("Compatibility review needed");
  await db.exec(`UPDATE "ResourceStarts" SET release=release-'compatibilityHold'
    WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1)`);
  const beforeResume = await usage();
  await tasks!.resume();
  await expect(runs).toContainText("sync · Resumed · Version 1", {
    timeout: 45000,
  });
  expect(host.workload.vms.size).toBe(1);
  const [second] = host.workload.vms.keys();
  expect(second).not.toBe(first);
  await expect(runs).toContainText("sync · Succeeded · Version 1", {
    timeout: 25000,
  });
  await expect(runs).toContainText(id);
  await runs.getByText("Result", { exact: true }).click();
  await expect(runs.getByRole("region", { name: "Task result" })).toContainText(
    '{"name":"Asha","rows":42}',
  );
  expect(host.releases.assigned.size).toBe(2);
  expect(host.workload.vms.size).toBe(0);
  expect((await usage()) - beforeResume).toBe(
    500 * host.workload.durations.get(second!)!,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});
