import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "linkedApi",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("a linked API pauses queued work and retries while an assigned attempt can finish", async ({
  page,
  consoleApp,
}) => {
  test.setTimeout(300000);
  const { db, host, origin, tasks } = consoleApp;
  const refresh = await seed(db, host, 8000);
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const sync = task({
        id: "sync",
        retry: {safe:true, maxAdditionalAttempts:1},
        run() { throw new Error("Offline"); }
      });`,
  };
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity'),
           (501,'Ledger','backend','user_capacity'),
           (502,'Support API','backend','user_capacity');`);
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const link = dialog.getByRole("checkbox", { name: "Depends on Ledger" });
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await expect(link).toBeVisible();
  await expect(dialog).not.toContainText("Support API");
  await link.click();
  await expect(link).toBeChecked();
  await expect(link).toBeEnabled();
  await page.reload();
  await button("Release Reports").click();
  await expect(link).toBeChecked();
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 25000,
  });
  await expect(
    dialog.getByRole("checkbox", { name: "Ledger", exact: true }),
  ).not.toBeChecked();
  await link.click();
  await expect(link).not.toBeChecked();
  await button("Run sync").click();
  await button("Submit run").click();
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  await expect(runs).toContainText("sync · Queued · Version 1");
  const runId = await runs.locator("code").innerText();
  const rows = runs.locator(":scope > li");
  const active = rows.filter({ hasText: runId });
  const deadline = await active.getByText(/^Deadline/).innerText();
  const close = button("Close dialog");
  await close.click();
  await button("Hardware for Ledger").click();
  await button("Save hardware").click();
  await button("Source for Ledger").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  const ledger = button("Release Ledger");
  const reports = button("Release Reports");
  const status = dialog.getByRole("status");
  await ledger.click();
  await button("Build and run").click();
  await expect(status).toHaveText("Running", { timeout: 30000 });
  await close.click();
  await reports.click();
  await expect(active).toContainText("sync · Queued · Version 1");
  await expect(dialog).not.toContainText("on hold");
  await link.click();
  await expect(link).toBeChecked();
  const exhaust = async () => {
    await db.exec(`
      UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
      WHERE "ownerId"='user_capacity'`);
    await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  };
  const restore = async () => {
    await refresh();
    await db.exec(`
      UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000
      WHERE "ownerId"='user_capacity'`);
  };
  // The API's new guest exists before it can serve traffic. Deliver a real
  // notification during that interval, then let the outbox try again.
  await exhaust();
  await expect(active).toContainText("Compute allowance used up");
  host.releases.starting = "a".repeat(40);
  await restore();
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(1);
  await expect(active).toContainText("Waiting for a dependency");
  await expect(active).toContainText(deadline);
  await expect.poll(async () => !!(await tasks!.getJob(runId))).toBe(true);
  await tasks!.resume();
  await expect.poll(async () => !!(await tasks!.getJob(runId))).toBe(false);
  await tasks!.pause();
  expect(host.releases.assigned.size).toBe(0);
  expect([...host.workload.vms.values()].map((vm) => vm.workload)).toEqual([
    "backend",
  ]);
  host.releases.starting = "";
  await expect(active).toContainText("sync · Queued · Version 1", {
    timeout: 20000,
  });
  await db.query('UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1', [
    runId,
  ]);
  host.releases.deferTaskResults = true;
  await tasks!.resume();
  await expect
    .poll(() => host.releases.assigned.size, { timeout: 20000 })
    .toBe(1);
  await tasks!.pause();
  await expect(active).toContainText("sync · Running · Version 1");
  await button("Run sync").click();
  await button("Submit run").click();
  await expect(rows).toHaveCount(2);
  const queued = rows.first();
  const queuedId = await queued.locator("code").innerText();
  await close.click();

  async function replace(letter: string) {
    await refresh();
    await consoleApp.setBranchHead(letter.repeat(40));
    await button("Source for Ledger").click();
    await button("Save source").click();
    await expect(dialog).toBeHidden();
    await ledger.click();
    await dialog.getByLabel("Force apply").check();
    await button("Build and replace").click();
    await expect(status).toHaveText("Verifying release", { timeout: 30000 });
    expect(await (await page.request.get(host.releases.url)).text()).toBe(
      "Store at " + letter.repeat(8),
    );
  }
  await replace("b");
  await expect(status).toHaveText("Running", { timeout: 25000 });
  await close.click();
  await reports.click();
  await expect(active).toContainText("sync · Running · Version 1");
  await expect(active).not.toContainText("Compatibility review needed");
  await expect(queued).toContainText("sync · Paused · Version 1");
  await expect(queued).toContainText("Ledger changed to bbbbbbbb");
  host.releases.deferTaskResults = false;
  await expect(active).toContainText("Retry paused", { timeout: 25000 });
  await expect(active).toContainText("Ledger changed to bbbbbbbb");
  await expect(active).toContainText(deadline);
  await active.getByText("Attempt history").click();
  await expect(active).toContainText("Attempt 1 · Failed");
  expect(host.workload.vms.size).toBe(1);
  const mailbox = await db.query<{ serviceId: string; releaseId: string }>(
    `SELECT j."serviceId", m."releaseId"
     FROM "ApiReviewEmailOutbox" m JOIN "JobReleases" j
       ON m."ownerId"=j."ownerId" AND j."releaseId"=ANY(m."heldReleaseIds")
     WHERE m."ownerId"='user_capacity'`,
  );
  expect(mailbox.rows).toHaveLength(1);
  const { serviceId, releaseId } = mailbox.rows[0]!;
  const before = await page.request.get(
    origin + "/api/trpc/project.jobHistory",
    {
      params: {
        input: JSON.stringify({ json: { projectId: 501, serviceId } }),
      },
    },
  );
  const old = (await before.json()).result.data.json[0].compatibility;
  expect(old.linked.target.releaseId).toBe(releaseId);
  await close.click();
  await replace("c");
  await button("Roll back").click();
  await expect(status).toHaveText("Rolled back", { timeout: 25000 });
  await exhaust();
  await restore();
  await expect
    .poll(async () => (await page.request.get(host.releases.url)).text(), {
      timeout: 20000,
    })
    .toBe("Store at bbbbbbbb");
  await page.goto("about:blank");
  const restarted = await consoleApp.restart();
  await page.goto(restarted + "/account");
  const notices = page.getByRole("list", { name: "Notifications" });
  const reviews = notices.getByRole("listitem").filter({
    has: page.getByRole("link", { name: "Review Reports" }),
  });
  await expect(reviews).toHaveCount(3);
  await expect(reviews.first()).toContainText("Ledger rolled back");
  await expect(reviews.first()).toContainText("Version 1");
  await expect(reviews.nth(1)).toContainText("Ledger entered production");
  await reviews.first().getByRole("link", { name: "Review Reports" }).click();
  await expect(active).toContainText(deadline);
  await expect(active).toContainText("Ledger rolled back to bbbbbbbb");
  await expect(queued).toContainText(queuedId);
  await expect(queued).toContainText("Ledger rolled back to bbbbbbbb");
  await expect(dialog).toContainText("1 job release on hold");
  await dialog.getByText("Release history", { exact: true }).click();
  const history = dialog.getByRole("list", { name: "Job releases" });
  await history.getByText(/Version 1/).click();
  const [restored] = host.workload.vms.values();
  await expect(history).toContainText("API release " + restored!.release!.id);
  expect(restored!.release!.id).toBe(releaseId);
  const replay = await page.request.post(
    restarted + "/api/trpc/project.changeJobCompatibility",
    {
      headers: { Origin: restarted },
      data: { json: { ...old.target, action: "resume" } },
    },
  );
  expect(replay.status()).toBe(409);
  const confirm = history.getByLabel("I reviewed version 1 for production");
  await confirm.check();
  await link.click();
  await expect(link).not.toBeChecked();
  await expect(history).toContainText("No linked production API", {
    timeout: 10000,
  });
  await expect(confirm).not.toBeChecked();
  await expect(active).toContainText("Retry paused");
  await button("Run sync").click();
  await button("Submit run").click();
  await expect(dialog).toContainText("This version is on hold.");
  await expect(rows).toHaveCount(2);
  await tasks!.drain();
  await db.exec(`UPDATE "TaskRunOutbox" SET "dueAt"=now()`);
  await expect.poll(async () => await tasks!.getWaitingCount()).toBe(2);
  await tasks!.resume();
  for (const id of [queuedId, runId]) {
    await expect.poll(async () => !!(await tasks!.getJob(id))).toBe(false);
  }
  await expect(queued).toContainText("sync · Paused · Version 1");
  expect(host.releases.assigned.size).toBe(1);
  expect(host.workload.vms.size).toBe(1);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await tasks!.pause();
  await link.click();
  await expect(link).toBeChecked();
  await expect(history).toContainText("Production API release " + releaseId, {
    timeout: 10000,
  });
  await confirm.check();
  await button("Resume version 1").click();
  await expect(queued).toContainText("sync · Queued · Version 1");
  await expect(active).toContainText("Retry queued");
  await expect(active).toContainText(deadline);
});
