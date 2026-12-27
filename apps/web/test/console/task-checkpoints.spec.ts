import { expect } from "@playwright/test";
import { deliverWhileHeld, openConsole, resumeVersion, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "taskCheckpoints",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(240_000);

test("concurrent workers and a replica crash preserve one run and its checkpoint across restart", async ({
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
          if (!checkpoint) {
            console.log("Private task output");
            return waitFor(3, { page: 2 });
          }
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
  // Model a recovered, long-held wait. Only the execution log is old.
  await db.exec(`
    CREATE FUNCTION "ageWaitLog"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.number = 1 THEN
        IF TG_OP = 'INSERT' THEN
          NEW."startedAt" := now() - interval '8 days';
        ELSE
          NEW."finishedAt" := now() - interval '7 days';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "ageWaitLog" BEFORE INSERT OR UPDATE ON "TaskAttempts"
      FOR EACH ROW EXECUTE FUNCTION "ageWaitLog"()
  `);
  await button("Run sync").click();
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  await button("Submit run").click();
  await expect(runs).toContainText("sync · Queued · Version 1");
  const id = await runs.locator("code").innerText();
  const deadline = await runs.getByText(/^Deadline/).innerText();
  host.releases.deferTaskResults = true;
  const notification = await consoleApp.crashTaskReplica(id);
  // The surviving worker already handled the duplicate while the replica
  // was waiting for its assignment reply. Deliver it again after the crash.
  expect(Boolean(await tasks!.getJob(id))).toBe(false);
  const replay = await tasks!.add(notification.name, notification.data, {
    jobId: id,
  });
  await tasks!.resume();
  await expect.poll(() => replay.getState()).toBe("completed");
  await tasks!.pause();
  await replay.remove();
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText("sync · Running · Version 1", {
    timeout: 20000,
  });
  await expect(runs.locator(":scope > li")).toHaveCount(1);
  await expect(runs).toContainText(id);
  await expect(runs).toContainText(deadline);
  await runs.getByText("Attempt history").click();
  await expect(runs).toContainText("Attempt 1 · Running");
  expect(host.releases.assigned.size).toBe(1);
  expect(host.workload.vms.size).toBe(1);
  const [first] = host.workload.vms.keys();
  host.releases.deferTaskResults = false;
  await expect(runs).toContainText("sync · Waiting · Version 1", {
    timeout: 25000,
  });
  await expect(runs).toContainText("Hardware released");
  expect(host.workload.vms.size).toBe(0);
  const stopped = await usage();
  expect(stopped).toBeGreaterThan(baseline);
  expect(stopped - baseline).toBe(500 * host.workload.durations.get(first!)!);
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
  expect((await pushClient(request, consoleApp)(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await expect(runs).toContainText("Compatibility review needed");
  const beforeResume = await usage();
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await expect(runs).toContainText(id);
  await expect(runs).toContainText(deadline);
  await expect(runs).toContainText("Compatibility review needed");
  await runs.getByRole("link", { name: "View run" }).click();
  const detail = page.getByRole("region", { name: "Task run" });
  await expect(detail).toContainText("Earlier attempt logs expired");
  await expect(detail.getByRole("log")).not.toContainText("Attempt 1 started");
  await expect(detail).not.toContainText("Private task output");
  await page.goto(restarted + "/projects");
  await button("Release Reports").click();
  await runs.getByText("Checkpoint", { exact: true }).click();
  await expect(
    runs.getByRole("region", { name: "Task checkpoint" }),
  ).toContainText('{"page":2}');
  await refresh();
  await deliverWhileHeld(consoleApp, id);
  expect(await usage()).toBe(beforeResume);
  expect(host.releases.assigned.size).toBe(1);
  await resumeVersion(page, 1);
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
  await page.reload();
  await button("Release Reports").click();
  await expect(runs.locator(":scope > li")).toHaveCount(1);
  await expect(runs).toContainText(id);
  await expect(runs).toContainText("sync · Succeeded · Version 1");
  await expect(runs).toContainText("Input and result expire");
  await runs.getByText("Attempt history").click();
  await expect(runs.locator("details ol > li")).toHaveCount(2);
  await expect(runs).toContainText("Attempt 1 · Checkpoint saved");
  await expect(runs).toContainText("Attempt 2 · Succeeded");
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
