import { expect } from "@playwright/test";
import { ownerTasks } from "@nmt/jobs/owner";
import {
  flagExternalChange,
  openConsole,
  ownerConnection,
  resumeVersion,
  test,
} from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "taskCancellation",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("only the owner can cancel a task run", async ({
  page,
  browser,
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
        retry: {safe: true, maxAdditionalAttempts: 1},
        run({wait}, {checkpoint, waitFor}){
          if (wait && !checkpoint) return waitFor(3, {page: 2});
          return 42;
        }
      });`,
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const latest = runs.locator(":scope > li").first();
  const cancel = latest.getByRole("button", { name: "Cancel run" });
  await openConsole(page, origin);
  const owner = ownerTasks(await ownerConnection(page, origin));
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

  await button("Run report").click();
  await button("Submit run").click();
  await expect(latest).toContainText("report · Queued");
  const runId = await latest.locator("code").innerText();
  await expect(cancel).toBeVisible();
  const endpoint = origin + "/api/jobs/runs";
  const options = { headers: { Origin: origin }, data: { runId } };
  expect(
    (await page.request.delete(endpoint, { data: { runId } })).status(),
  ).toBe(403);
  const forged = await page.request.delete(endpoint, {
    ...options,
    data: { runId, ownerId: "user_capacity" },
  });
  expect(forged.status()).toBe(400);
  const other = await browser.newPage();
  host.identity.id = "user_other";
  try {
    await openConsole(other, origin);
    await other.goto(origin + "/projects");
    await expect(
      other.getByRole("button", { name: "Release Reports" }),
    ).toHaveCount(0);
    expect((await other.request.delete(endpoint, options)).status()).toBe(404);
  } finally {
    host.identity.id = "user_capacity";
    await other.close();
  }
  await page.reload();
  await button("Release Reports").click();
  await expect(latest).toContainText("report · Queued");
  await cancel.click();
  await expect(latest).toContainText("report · Cancelled");
  expect((await page.request.delete(endpoint, options)).ok()).toBe(true);
  await tasks!.resume();
  await page.reload();
  await button("Release Reports").click();
  await expect(latest).toContainText(runId);
  await expect(latest).toContainText("report · Cancelled");
  await expect(cancel).toHaveCount(0);
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(0);
  const usage = async () => {
    const result = await db.query<{ used: string }>(`
      SELECT sum("usedMilliCuMs")::text AS used FROM "MonthlyComputeGrants"
      WHERE "ownerId"='user_capacity'`);
    return Number(result.rows[0]!.used);
  };
  await test.step("cancel a released wait before restarting delivery", async () => {
    await refresh();
    await button("Run report").click();
    await dialog.getByLabel("JSON input").fill('{"wait":true}');
    await button("Submit run").click();
    await expect(latest).toContainText("report · Running", { timeout: 20000 });
    await tasks!.pause();
    await expect(latest).toContainText("report · Waiting", { timeout: 25000 });
    expect(host.workload.vms.size).toBe(0);
    const charged = await usage();
    await cancel.click();
    await expect(latest).toContainText("report · Cancelled");
    await latest.getByText("Checkpoint", { exact: true }).click();
    await expect(
      latest.getByRole("region", { name: "Task checkpoint" }),
    ).toContainText('{"page":2}');
    await tasks!.resume();
    await page.reload();
    await button("Release Reports").click();
    await expect(latest).toContainText("report · Cancelled");
    expect(await usage()).toBe(charged);
  });

  await test.step("late output cannot overtake cancellation or release unconfirmed hardware", async () => {
    await refresh();
    const baseline = await usage();
    let sendOutput!: () => void;
    let stop!: () => void;
    const outputGate = new Promise<void>((resolve) => {
      sendOutput = resolve;
    });
    const stopGate = new Promise<void>((resolve) => {
      stop = resolve;
    });
    let ready = false;
    let stopping = false;
    host.releases.beforeTaskReply = () => {
      ready = true;
      return outputGate;
    };
    host.releases.beforeTaskStop = () => {
      stopping = true;
      return stopGate;
    };
    try {
      await button("Run report").click();
      await button("Submit run").click();
      await expect(latest).toContainText("report · Running", {
        timeout: 20000,
      });
      await expect.poll(() => ready).toBe(true);
      const [id] = host.workload.vms.keys();
      expect(host.releases.assigned.size).toBe(2);
      await expect(cancel).toBeVisible();
      const running = await latest.locator("code").innerText();
      expect(await owner.cancel(running)).toMatchObject({
        status: "cancelling",
        canCancel: false,
      });
      await expect(latest).toContainText("report · Cancelling");
      await expect(cancel).toHaveCount(0);
      await expect.poll(() => stopping).toBe(true);
      expect(host.workload.vms.size).toBe(1);
      sendOutput();
      await page.reload();
      await button("Release Reports").click();
      await expect(latest).toContainText("report · Cancelling");
      host.loseReply.add(id!);
      host.tunnel.unreachable.add(id!);
      stop();
      await expect(latest).toContainText("Recovery required");
      expect((await owner.status(running)).status).toBe("recovery");
      await expect(latest).toContainText("Hardware held");
      expect(await usage()).toBe(baseline);
      expect(host.workload.vms.size).toBe(0);
      await page.goto("about:blank");
      host.tunnel.unreachable.delete(id!);
      const restarted = await consoleApp.restart();
      await page.goto(restarted + "/projects");
      await button("Release Reports").click();
      await expect(latest).toContainText("report · Cancelled", {
        timeout: 15000,
      });
      await expect(latest.getByText("Result", { exact: true })).toHaveCount(0);
      await latest.getByText("Attempt history").click();
      await expect(latest).toContainText("Attempt 1 · Cancelled");
      expect(host.workload.vms.size).toBe(0);
      expect(host.releases.assigned.size).toBe(2);
      expect((await usage()) - baseline).toBe(
        500 * host.workload.durations.get(id!)!,
      );
      await page.setViewportSize({ width: 375, height: 812 });
      expect(
        await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    } finally {
      sendOutput();
      stop();
      host.releases.beforeTaskReply = undefined;
      host.releases.beforeTaskStop = undefined;
    }
  });

  await test.step("a deadline passes during suspension and compatibility review", async () => {
    await tasks!.pause();
    await refresh();
    const baseline = await usage();
    await db.exec(`
      CREATE FUNCTION "shortRun"() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.deadline := clock_timestamp() + interval '10 seconds';
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER "shortRun" BEFORE INSERT ON "TaskRuns"
        FOR EACH ROW EXECUTE FUNCTION "shortRun"();
    `);
    await button("Run report").click();
    await button("Submit run").click();
    await expect(latest).toContainText("report · Queued");
    const id = await latest.locator("code").innerText();
    await db.exec(`
      DROP TRIGGER "shortRun" ON "TaskRuns";
      DROP FUNCTION "shortRun"();
      UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
        WHERE "ownerId"='user_capacity';
    `);
    await flagExternalChange(page, 1);
    await expect(latest).toContainText("External API changed");
    await expect(latest).toContainText("Deadline passed", { timeout: 15000 });
    await expect(cancel).toHaveCount(0);
    await db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$1
      WHERE "ownerId"='user_capacity'`,
      [baseline],
    );
    await expect(dialog).toContainText("1 job release on hold");
    await resumeVersion(page, 1);
    await tasks!.resume();
    await page.reload();
    await button("Release Reports").click();
    await expect(latest).toContainText(id);
    await expect(latest).toContainText("Deadline passed");
    expect(host.releases.assigned.size).toBe(2);
    expect(await usage()).toBe(baseline);
  });

  await test.step("a queue longer than the recent list still lets the owner cancel the oldest run", async () => {
    await tasks!.pause();
    await button("Run report").click();
    await button("Submit run").click();
    await expect(latest).toContainText("report · Queued");
    const oldest = await latest.locator("code").innerText();
    for (let index = 0; index < 5; index++) {
      const previous = await latest.locator("code").innerText();
      await button("New run").click();
      await button("Submit run").click();
      await expect(latest.locator("code")).not.toHaveText(previous);
    }
    await expect(runs).not.toContainText(oldest);
    await expect(button("Older runs")).toBeVisible();
    await button("Older runs").click();
    const row = runs.locator(":scope > li").filter({ hasText: oldest });
    await expect(row).toContainText("report · Queued");
    await row.getByRole("button", { name: "Cancel run" }).click();
    await expect(row).toContainText("report · Cancelled");
    await button("Latest runs").click();
    await expect(latest).toContainText("report · Queued");
    expect(host.workload.vms.size).toBe(0);
  });
});
