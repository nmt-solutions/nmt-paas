import { expect, type Page } from "@playwright/test";
import { ownerTasks } from "@nmt/jobs/owner";
import {
  flagExternalChange,
  openConsole,
  ownerConnection,
  test,
} from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "taskInspection",
  trace: "off",
  video: "off",
  screenshot: "off",
});

async function deniedReads(page: Page, origin: string, runId: string) {
  for (const [procedure, input] of [
    ["taskResult", runId],
    ["taskCheckpoint", { runId, number: 1 }],
  ] as const) {
    const response = await page.request.get(
      origin + "/api/trpc/project." + procedure,
      {
        params: { input: JSON.stringify({ json: input }) },
      },
    );
    expect(response.status(), procedure).toBe(404);
    expect(await response.text()).not.toMatch(/Private input|"rows"|"page"/);
  }
}

test("the owner follows one run across a broken connection, reload and review", async ({
  page,
  browser,
  request,
  consoleApp,
}) => {
  test.setTimeout(300_000);
  const { db, host, origin, tasks } = consoleApp;
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity'), (501,'Ledger','backend','user_capacity');`);
  host.releases.files = {
    "tasks/greet.ts": `import { task } from "@nmt/jobs";
      export const sync = task({
        id: "sync",
        retry: {safe: true, maxAdditionalAttempts: 1},
        run(input, { checkpoint, waitFor }) {
          if (!checkpoint) {
            console.error("Private guest output", "é".repeat(50000));
            return waitFor(2, { page: 2 });
          }
          return { rows: checkpoint.page * 21 };
        },
        onCancel: {
          run() {
            console.log("Private hook output");
            throw new Error("Private guest output");
          }
        }
      });`,
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  await openConsole(page, origin);
  const owner = ownerTasks(await ownerConnection(page, origin));
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  const link = dialog.getByLabel("Depends on Ledger");
  await link.click();
  await expect(link).toBeChecked();
  await expect(link).toBeEnabled();
  await button("Publish job image").click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 25000,
  });
  await button("Run sync").click();
  // Move only this fixture's retention window. Let the stream observe
  // expiry with both JSON disclosures open, before or after collection.
  await db.exec(`
    CREATE FUNCTION "ageInspection"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='INSERT' THEN
        NEW."acceptedAt" := now() - interval '8 days';
      ELSIF OLD.state <> 'terminal' AND NEW.state='terminal' THEN
        NEW."terminalAt" := now() - interval '7 days' + interval '20 seconds';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "ageInspection" BEFORE INSERT OR UPDATE ON "TaskRuns"
      FOR EACH ROW EXECUTE FUNCTION "ageInspection"();
  `);
  const payload = '{"note":"Private input"}';
  await dialog.getByLabel("JSON input").fill(payload);
  await dialog.getByText("Retry key", { exact: true }).click();
  const original = await dialog.getByLabel("Key for this run").inputValue();
  await button("Submit run").click();
  await expect(runs).toContainText("sync · Paused · Version 1");
  await expect(runs).toContainText("Waiting for a dependency");
  // Ledger has no release. Unlink it so the run can start after review.
  // The version history must still show the dependency at acceptance.
  await link.click();
  await expect(link).not.toBeChecked();
  await expect(runs).toContainText("sync · Queued · Version 1");
  const id = await runs.locator("code").innerText();
  const deadline = await runs.getByText(/^Deadline/).innerText();
  const history = (client: Page, runId: string) =>
    client.request.get(origin + "/api/trpc/project.earlierTaskAttempts", {
      params: { input: JSON.stringify({ json: { runId, before: 3 } }) },
    });
  await flagExternalChange(page, 1);
  await expect(runs).toContainText("External API changed");
  const stream = origin + "/api/jobs/runs/" + id;
  const connected = () =>
    page.waitForResponse(
      (r) =>
        r.url() === stream &&
        r.headers()["content-type"]?.startsWith("text/event-stream") === true,
    );
  const view = runs.getByRole("link", { name: "View run" });
  await expect(view).toBeVisible();
  const [first] = await Promise.all([connected(), view.click()]);
  expect(first.status()).toBe(200);
  const detail = page.getByRole("region", { name: "Task run" });
  await expect(detail).toContainText(id);
  await expect(detail).toContainText(deadline);
  await expect(detail).toContainText("External API changed");
  await expect(detail).toContainText("Up to 1 retry");
  await expect(detail).not.toContainText("Private input");
  await expect(detail.getByRole("log")).not.toContainText("Run accepted");
  expect((await request.get(stream, { timeout: 5000 })).status()).toBe(401);
  const other = await browser.newPage();
  host.identity.id = "user_other";
  await openConsole(other, origin);
  host.identity.id = "user_capacity";
  const foreign = await other.request.get(stream, { timeout: 5000 });
  expect(foreign.status()).toBe(404);
  expect(await foreign.text()).not.toContain("Ledger");
  const denied = await other.request.delete(origin + "/api/jobs/runs", {
    headers: { Origin: origin },
    data: { runId: id },
  });
  expect(denied.status()).toBe(404);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(detail).toContainText(id);
  await detail.getByText("Versions", { exact: true }).click();
  await expect(detail).toContainText("Ledger · Awaiting first release");
  const resume = button("Resume version 1");
  await expect(resume).toBeDisabled();
  await detail.getByLabel("I reviewed version 1 for production").check();
  await resume.click();
  await expect(detail).not.toContainText("External API changed");
  await expect(detail).toContainText("Queued");
  expect(
    await detail.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await refresh();
  const reconnect = connected();
  await consoleApp.disconnectRun(id);
  await expect(page.getByText("Reconnecting…")).toBeVisible({ timeout: 15000 });
  await expect(detail).toBeHidden();
  expect((await reconnect).status()).toBe(200);
  await expect(detail).toContainText(id);
  await tasks!.resume();
  const log = detail.getByRole("log");
  await expect(log).toContainText("Attempt 1 started", { timeout: 35000 });
  await expect(log).toContainText("Checkpoint saved", { timeout: 35000 });
  await expect(log).toContainText("Output truncated at 100000 bytes");
  await expect(log).not.toContainText("Private guest output");
  await expect(log).toContainText("Attempt 2 succeeded", { timeout: 45000 });
  await expect(log).not.toContainText("Private input");
  await expect(detail).toContainText(deadline);
  await detail.getByText("Checkpoint", { exact: true }).click();
  await expect(
    detail.getByRole("region", { name: "Task checkpoint" }),
  ).toContainText('{"page":2}');
  await detail.getByText("Result", { exact: true }).click();
  await expect(
    detail.getByRole("region", { name: "Task result" }),
  ).toContainText('{"rows":42}');
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(2);
  await deniedReads(other, origin, id);
  expect((await history(other, id)).status()).toBe(404);
  await other.close();
  await expect(detail).toContainText("Input and result expired", {
    timeout: 30000,
  });
  await expect(detail).toContainText("Checkpoint expired");
  await expect(detail.getByRole("region", { name: "Task result" })).toHaveCount(
    0,
  );
  await expect(
    detail.getByRole("region", { name: "Task checkpoint" }),
  ).toHaveCount(0);
  await deniedReads(page, origin, id);
  await db.exec('DROP TRIGGER "ageInspection" ON "TaskRuns"');
  await page.reload();
  await expect(detail).toContainText("Input and result expired");
  // Late cancellation cannot replace a successful outcome or restore data.
  expect(await owner.cancel(id)).toMatchObject({
    id,
    status: "succeeded",
    state: "terminal",
    expired: true,
    canCancel: false,
  });
  await page.goto(origin + "/projects");
  await button("Release Reports").click();
  await button("Run sync").click();
  await dialog.getByLabel("JSON input").fill(payload);
  await dialog.getByText("Retry key", { exact: true }).click();
  await dialog.getByLabel("Key for this run").fill(original);
  await button("Submit run").click();
  await expect(dialog).toContainText("Accepted run " + id);
  const receipt = dialog.getByRole("link", { name: "Accepted run " + id });
  await expect(receipt).toHaveAttribute("href", "/projects/runs/" + id);
  await expect(dialog).toContainText("Run data expired");
  await expect(runs.locator(":scope > li")).toHaveCount(1);
  expect(host.releases.assigned.size).toBe(2);

  await tasks!.pause();
  await button("New run").click();
  await button("Submit run").click();
  await expect(runs.locator(":scope > li")).toHaveCount(2);
  const nextId = await runs.locator("code").first().innerText();
  // An unresolved batch of sibling uploads fills the account. A new
  // submission must fail, but the accepted run can still be cancelled
  // and its bounded hook can finish without storing output.
  await db.exec(`
    INSERT INTO "Artifacts" ("ownerId","projectId","serviceId","environmentId",
      "requestId",name,bytes,sha256,"expiresAt",state)
    SELECT p."userId",p.id,s.id,p."productionEnvironmentId",gen_random_uuid(),
      'report',8000000,repeat('a',64),now(),'unknown'
    FROM "Projects" p JOIN "ProjectServices" s ON s."projectId"=p.id
    CROSS JOIN generate_series(1,250) WHERE p.id=501 AND s.name='Ledger'
  `);
  await button("New run").click();
  await button("Submit run").click();
  await expect(dialog).toContainText("Storage limit reached");
  await expect(runs.locator(":scope > li")).toHaveCount(2);
  const prior = await history(page, id);
  expect((await prior.json()).result.data.json).toHaveLength(2);
  const next = await history(page, nextId);
  expect((await next.json()).result.data.json).toEqual([]);
  await runs.getByRole("link", { name: "View run" }).first().click();
  await button("Cancel run").click();
  await expect(detail).toContainText("Cancellation hook · Queued");
  await refresh();
  await tasks!.resume();
  await expect(detail).toContainText("Cancellation hook · Failed", {
    timeout: 45000,
  });
  await expect(log).toContainText("Hook attempt 1 failed");
  await expect(log).toContainText("Log skipped · Storage full");
  await expect(detail).not.toContainText("Private hook output");
  await expect(detail).not.toContainText("Private guest output");
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(3);
  await page.reload();
  await expect(detail).toContainText("sync · Cancelled");
  await expect(log).toContainText("Log skipped · Storage full");
  await expect(detail).toContainText("Cancellation hook · Failed");
  await expect(detail).toContainText("Hook retries off");
  await detail.getByText("Hook history").click();
  await expect(detail).toContainText("Attempt 1 · Failed");
  await expect(button("Cancel run")).toBeHidden();

  const revoked = page.url();
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
  await expect(owner.status(id)).rejects.toMatchObject({ status: 404 });
  await expect(owner.cancel(nextId)).rejects.toMatchObject({ status: 404 });
  await expect(detail).toHaveCount(0, { timeout: 10000 });
  await expect(
    page.getByText("Run unavailable. Check your access."),
  ).toBeVisible();
  await page.goto(revoked);
  await expect(
    page.getByText("Run unavailable. Check your access."),
  ).toBeVisible();
  await expect(detail).toHaveCount(0);
  await db.exec(`UPDATE "Projects" SET "userId"='user_capacity' WHERE id=501`);
  await button("Reconnect").click();
  await expect(detail).toContainText("sync · Cancelled");
  for (const session of host.sessions.values()) {
    if (session.user_id === "user_capacity") session.status = "revoked";
  }
  await expect(owner.status(nextId)).rejects.toMatchObject({ status: 401 });
  await expect(detail).toHaveCount(0, { timeout: 10000 });
  await expect(
    page.getByText("Run unavailable. Check your access."),
  ).toBeVisible();
  expect((await page.request.get(stream, { timeout: 5000 })).status()).toBe(
    401,
  );
});
