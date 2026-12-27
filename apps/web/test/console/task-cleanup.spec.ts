import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "taskCleanup",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(180_000);

test("the owner can follow cleanup across a lost stop reply and restart without customer finalization", async ({
  page,
  consoleApp,
}) => {
  const { db, host, origin, tasks } = consoleApp;
  await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity');`);
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const report = task({
        id: "report",
        run() {
          throw new Error("Private diagnostic");
        }
      });`,
  };
  const usage = async () => {
    const { rows } = await db.query<{ used: string }>(`
      SELECT sum("usedMilliCuMs")::text AS used FROM "MonthlyComputeGrants"
      WHERE "ownerId"='user_capacity'`);
    return Number(rows[0]!.used);
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const run = runs.locator(":scope > li").first();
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

  // Keep the first stop in flight until the owner sees cleanup start.
  let releaseStop!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });
  let releaseRetry!: () => void;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let stopping = false;
  host.releases.beforeTaskStop = () => {
    stopping = true;
    return gate;
  };
  try {
    const beforeRun = await usage();
    await button("Run report").click();
    await button("Submit run").click();
    await expect(run).toContainText("report · Queued");
    const id = await run.locator("code").innerText();
    await tasks!.resume();
    await expect.poll(() => stopping, { timeout: 25000 }).toBe(true);
    await expect(run).toContainText("Cleaning up");
    await expect(run).toContainText("Task access revoked");
    expect(host.workload.vms.size).toBe(1);
    const [executionId] = host.workload.vms.keys();

    // Even if a hook existed, neither quota nor compatibility permits it.
    await tasks!.pause();
    // A signed observation may have recorded part of the task before the
    // fixture overwrites the balance to simulate exhaustion.
    const runningCharge = (await usage()) - beforeRun;
    await db.exec(`
      UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
        WHERE "ownerId"='user_capacity';
      UPDATE "ResourceStarts" SET release=release||'{"compatibilityHold":{"id":"review"}}'::jsonb
        WHERE "requestId" IN (SELECT "releaseId" FROM "JobReleases" WHERE version=1);
    `);
    const baseline = await usage();
    // Lose the first receipt, then kill the process during the retry.
    // No worker will be left to mark the second command as unanswered.
    let retrying = false;
    host.releases.beforeTaskStop = () => {
      retrying = true;
      return retryGate;
    };
    host.loseReply.add(executionId!);
    releaseStop();
    await expect.poll(() => retrying).toBe(true);
    await expect(run).toContainText("Recovery required");
    await expect(run).toContainText("Retrying cleanup");
    await expect(run).toContainText("Hardware held");
    expect(host.workload.vms.size).toBe(0);
    expect(await usage()).toBe(baseline);

    await page.goto("about:blank");
    host.tunnel.unreachable.add(executionId!);
    const restarted = await consoleApp.restart({
      crashWithAdmissionClosed: true,
    });
    releaseRetry();
    await page.goto(restarted + "/projects");
    await button("Release Reports").click();
    await expect(run).toContainText(id);
    await expect(button("Run report")).toHaveCount(0);
    await expect(run).toContainText("Hardware held");
    await expect(run).toContainText("Task access revoked");
    await expect(run).toContainText("Retrying cleanup");
    expect(await usage()).toBe(baseline);
    host.tunnel.unreachable.delete(executionId!);
    // Respect the original grace cutoff and hard kill confirmation window.
    await expect(run).toContainText("report · Failed", { timeout: 75000 });
    await page.reload();
    await button("Release Reports").click();
    await expect(run).toContainText(id);
    await run.getByText("Attempt history").click();
    await expect(run).toContainText("Cleanup complete · Hardware released");
    await expect(dialog).not.toContainText("Private diagnostic");
    expect(host.releases.assigned.size).toBe(1);
    expect(host.workload.vms.size).toBe(0);
    const duration = host.workload.durations.get(executionId!)!;
    expect(duration).toBeGreaterThan(0);
    const cleanupCharge = (await usage()) - baseline;
    expect(cleanupCharge).toBeGreaterThanOrEqual(0);
    expect(runningCharge + cleanupCharge).toBe(500 * duration);
  } finally {
    releaseStop();
    releaseRetry();
    host.releases.beforeTaskStop = undefined;
  }
});
