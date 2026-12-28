import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { pushClient } from "./push-client";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "push",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test("a signed-in customer can create services but cannot submit private Docker jobs", async ({
  page,
  consoleApp: { origin, host, db },
}) => {
  host.identity.id = "user_new_customer";
  await openConsole(page, origin);
  const before = await db.query('SELECT count(*) AS total FROM "Deployments"');
  for (const path of [
    "deployment.deploy",
    "app.redeploy",
    "deployment.retryPublication",
    "app.redeploy,project.requestStart?batch=1",
  ]) {
    const response = await page.request.post(origin + "/api/trpc/" + path, {
      headers: { Origin: origin },
      data: { json: { appId: 1, deploymentId: 11 } },
    });
    expect(response.status(), path).toBe(403);
  }
  const after = await db.query('SELECT count(*) AS total FROM "Deployments"');
  expect(after.rows).toEqual(before.rows);
  await page.goto(origin + "/projects/new/import/4567");
  await expect(page).toHaveURL(origin + "/projects/new");
  await expect(page.getByLabel("Project name")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Import from GitHub" }),
  ).toHaveCount(0);
});

test("a signed deployed-branch push queues a release that survives reopening the console", async ({
  page,
  request,
  consoleApp,
}) => {
  const { host, db, origin } = consoleApp;
  host.identity.id = "user_branch";
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy")
      VALUES (606,'Branch','user_branch','user_branch');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_branch','user_branch',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
      VALUES (606,'Shop','frontend','user_branch');
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Shop").click();
  await button("Save hardware").click();
  await button("Source for Shop").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  const push = pushClient(request, consoleApp);
  const commit = "b".repeat(40);
  await consoleApp.setBranchHead(commit);
  expect((await push(commit, {}, randomUUID(), true)).status()).toBe(401);
  expect((await push(commit, { ref: "refs/tags/main" })).status()).toBe(204);
  expect((await push("0".repeat(40), { deleted: true })).status()).toBe(204);
  expect((await push("invalid")).status()).toBe(400);
  await push(commit, { installation: { id: 457 } });
  await push(commit, { ref: "refs/heads/release/api" });
  await push(commit, { repository: { id: 4567, full_name: "studio/other" } });
  await push("a".repeat(40));
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=606`);
  await push(commit);
  await db.exec(`UPDATE "Projects" SET "userId"='user_branch' WHERE id=606`);
  await db.exec(
    `UPDATE "GithubAppInstallations" SET state='started' WHERE "userId"='user_branch'`,
  );
  await push(commit);
  await db.exec(
    `UPDATE "GithubAppInstallations" SET state='completed' WHERE "userId"='user_branch'`,
  );
  await button("Release Shop").click();
  await expect(dialog.getByRole("status")).toHaveText("Not running");
  await expect(dialog.getByText("Push history")).toHaveCount(0);
  await button("Close dialog").click();
  expect((await push(commit)).status()).toBe(202);
  await page.reload();
  await button("Release Shop").click();
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  await expect(dialog.getByRole("alert")).toContainText("We’re at capacity.");
  await dialog.getByText("Push history").click();
  await expect(dialog.getByRole("listitem")).toContainText("bbbbbbbb");
  await expect(dialog.getByRole("listitem")).toContainText(
    "Waiting for capacity",
  );
  const newer = "c".repeat(40);
  await consoleApp.setBranchHead(newer);
  const delivery = randomUUID();
  const responses = await Promise.all([
    push(newer, {}, delivery),
    push(newer, {}, delivery),
  ]);
  expect(responses.map((reply) => reply.status())).toEqual([202, 202]);
  await push(commit);
  await push(newer);
  await push(newer, { sender: { id: 99 } });
  await page.reload();
  await button("Release Shop").click();
  await dialog.getByText("Push history").click();
  await expect(dialog.getByRole("listitem")).toHaveText([
    /cccccccc.*Waiting for capacity/,
    /bbbbbbbb.*Superseded/,
  ]);
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  await push(newer);
  await page.reload();
  await button("Release Shop").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  // Both requests see the same original service. The second commit is
  // still the head when the first transaction wins the project lock.
  const earlier = "d".repeat(40);
  const latest = "e".repeat(40);
  const slow = await consoleApp.delayCommit(earlier);
  const first = push(earlier);
  await slow.checking;
  const slower = await consoleApp.delayCommit(latest);
  const last = push(latest);
  await slower.checking;
  await slow.resume();
  expect((await first).status()).toBe(202);
  await slower.resume();
  expect((await last).status()).toBe(202);
  await dialog.getByText("Push history").click();
  await expect(dialog.getByRole("listitem").first()).toHaveText(
    /eeeeeeee.*Waiting for capacity/,
  );
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  expect(host.workload.vms.size).toBe(0);

  // A delayed source check must not restore an older commit over a push
  // accepted while the owner was saving settings.
  await button("Close dialog").click();
  await button("Source for Shop").click();
  await expect(dialog).toContainText("Commit eeeeeeee");
  await dialog.getByLabel("Source root").fill("packages/shop");
  const delayedSave = await consoleApp.delayCommit(latest);
  const response = page.waitForResponse((reply) =>
    reply.url().includes("project.saveSource"),
  );
  await button("Save source").click();
  await delayedSave.checking;
  const head = "f".repeat(40);
  await consoleApp.setBranchHead(head);
  expect((await push(head)).status()).toBe(202);
  await delayedSave.resume();
  expect((await response).status()).toBe(409);
  await expect(dialog.getByRole("alert")).toContainText("Source changed");
  await expect(dialog).toContainText("Commit ffffffff");
  await expect(dialog.getByLabel("Source root")).toHaveValue("packages/shop");
  await page.reload();
  await button("Release Shop").click();
  await expect(dialog).toContainText(head);
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  await db.exec(
    `UPDATE "Projects" SET "resourceStatus"='inactive' WHERE id=606`,
  );
});

test("an active build finishes late and only the latest queued commit reaches production", async ({
  page,
  request,
  consoleApp,
}) => {
  const { host, db, origin } = consoleApp;
  const refreshCapacity = await seed(db, host, 8000);
  test.setTimeout(180000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await consoleApp.setBranchHead("a".repeat(40));
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await button("Secrets for Store").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  const push = pushClient(request, consoleApp);
  const advance = async (letter: string) => {
    const commit = letter.repeat(40);
    await consoleApp.setBranchHead(commit);
    expect((await push(commit)).status()).toBe(202);
  };
  host.releases.holdBuild = true;
  await advance("b");
  await button("Release Store").click();
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("Building", { timeout: 20000 });
  const [active] = host.workload.vms.values();
  expect(active?.release?.commit).toBe("b".repeat(40));
  await advance("f");
  await expect(dialog).toContainText("Queued ffffffff");
  await db.exec(`UPDATE "ResourceStarts" SET deadline=now()-interval '1 second'
    WHERE "projectId"=501 AND state='queued'`);
  await dialog.getByText("Push history").click();
  await expect(dialog.getByRole("listitem").first()).toHaveText(
    /ffffffff.*Wait expired/,
    { timeout: 10000 },
  );
  await advance("c");
  await advance("d");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await button("Release Store").click();
  await expect(status).toHaveText("Building");
  await expect(dialog).toContainText("Queued dddddddd");
  await dialog.getByText("Push history").click();
  const history = dialog.getByRole("listitem");
  await expect(history).toHaveText([
    /dddddddd.*Queued/,
    /cccccccc.*Superseded/,
    /ffffffff.*Wait expired/,
    /bbbbbbbb.*Building/,
  ]);
  expect(Array.from(host.workload.vms.keys())).toEqual([active!.executionId]);
  expect((await request.get(host.releases.url)).status()).toBe(503);
  host.releases.holdBuild = false;
  await expect(status).toHaveText("Running", { timeout: 35000 });
  await expect(dialog).toContainText("Serving dddddddd");
  await expect(history).toHaveText([
    /dddddddd.*Serving/,
    /cccccccc.*Superseded/,
    /ffffffff.*Wait expired/,
    /bbbbbbbb.*Superseded/,
  ]);
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at dddddddd",
  );
  expect(host.workload.vms.size).toBe(1);
  await push("b".repeat(40));
  await page.reload();
  await button("Release Store").click();
  await expect(dialog).toContainText("Serving dddddddd");
  // A newer push arrives after a candidate has booted but before management
  // receives its ready receipt. The delayed reply must never route traffic.
  let resume!: () => void;
  let ready = false;
  const delayed = new Promise<void>((resolve) => {
    resume = resolve;
  });
  host.releases.beforeReady = async (scope) => {
    if (scope.release?.commit !== "a".repeat(40)) return;
    ready = true;
    await delayed;
  };
  await advance("a");
  await expect.poll(() => ready, { timeout: 25000 }).toBe(true);
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at dddddddd",
  );
  await advance("e");
  resume();
  await expect(status).toHaveText("Building", { timeout: 15000 });
  await expect(dialog).toContainText("Serving dddddddd");
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at dddddddd",
  );
  await expect(dialog).toContainText("Serving eeeeeeee", { timeout: 30000 });
  await expect(status).toHaveText("Running", { timeout: 20000 });
  await page.reload();
  await button("Release Store").click();
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at eeeeeeee",
  );
  await expect(dialog).toContainText("Serving eeeeeeee");
  expect(host.workload.vms.size).toBe(1);
  const [serving] = host.workload.vms.values();
  const staleCancel = await page.request.post(
    origin + "/api/trpc/project.controlRelease",
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId: 501,
          serviceId: serving!.serviceId,
          requestId: serving!.requestId,
          releaseId: serving!.release!.id,
          action: "stop",
          build: false,
          intent: "replacement",
        },
      },
    },
  );
  expect(staleCancel.status()).toBe(404);
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at eeeeeeee",
  );
  await expect(dialog.getByText("Push history")).toBeVisible();
  await dialog.getByText("Push history").click();
  await expect(history.first()).toHaveText(/eeeeeeee.*Serving/);
  await expect(history.nth(1)).toHaveText(/aaaaaaaa.*Superseded/);
  await expect(history.nth(2)).toHaveText(/dddddddd.*Published/);
  await button("Stop service").click();
  await expect(dialog).toContainText("Service stopped");
  await refreshCapacity();
  await advance("1");
  await expect(history.first()).toHaveText(/11111111.*Published/, {
    timeout: 25000,
  });
  await expect(status).toHaveText("Image ready · Service unchanged");
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  expect((await request.get(host.releases.url)).status()).toBe(503);
  await button("Start service").click();
  await expect(dialog).toContainText("Serving eeeeeeee", { timeout: 15000 });
  expect(await (await request.get(host.releases.url)).text()).toBe(
    "Store at eeeeeeee",
  );
  expect([...host.workload.vms.values()][0]?.volumeId).toBe(serving!.volumeId);
  await button("Stop service").click();
  await expect(dialog).toContainText("Desired stopped · Observed stopped");
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
  await expect(dialog).toContainText("Release status unavailable");
  await expect(history).toHaveCount(0);
  await db.exec(
    `UPDATE "WorkloadNodes" SET "revokedAt"=now() WHERE "ownerId"='user_operator'`,
  );
});

test("an automatic job release cannot spend an exhausted allowance or acknowledge a hold", async ({
  page,
  request,
  consoleApp,
}) => {
  const { host, db, origin } = consoleApp;
  host.identity.id = "user_job_push";
  const serviceId = randomUUID();
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy")
      VALUES (607,'Tasks','user_job_push','user_job_push');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_job_push','user_job_push',457,'completed');
    INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ('user_job_push','Free');
    INSERT INTO "MonthlyComputeGrants"
      ("ownerId","monthStart","catalogVersion","usedMilliCuMs","includedMilliCuMs")
      VALUES ('user_job_push',date_trunc('month',now() at time zone 'UTC'),'2026-11-07.3',720000000000,720000000000);
  `);
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
    VALUES ($1,607,'Sync','job','user_job_push')`,
    [serviceId],
  );
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Sync").click();
  await button("Save hardware").click();
  await button("Source for Sync").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await dialog.getByLabel("Use default branch").uncheck();
  await dialog.getByLabel("Deployed branch").fill("release/api");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await db.query(
    `INSERT INTO "ResourceStarts"
    ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan,release,"createdAt")
    SELECT p."userId",$1,p.id,p."productionEnvironmentId",s.id,'build',s.hardware,'released',now(),'Free',$2::jsonb,now()-interval '1 day'
    FROM "Projects" p JOIN "ProjectServices" s ON p.id=s."projectId" WHERE s.id=$3`,
    [
      randomUUID(),
      JSON.stringify({
        compatibilityHold: { id: randomUUID(), dependencies: {} },
      }),
      serviceId,
    ],
  );
  const push = pushClient(request, consoleApp);
  const commit = "b".repeat(40);
  const delivery = { installation: { id: 457 }, ref: "refs/heads/release/api" };
  await push(commit, { installation: { id: 457 } });
  await push(commit, { ref: delivery.ref });
  await button("Release Sync").click();
  await expect(dialog).toContainText("1 job release on hold");
  await expect(dialog.getByText("Push history")).toHaveCount(0);
  expect((await push(commit, delivery)).status()).toBe(202);
  await page.reload();
  await button("Release Sync").click();
  await expect(dialog.getByRole("status")).toHaveText(
    "Compute allowance exhausted",
  );
  await expect(dialog).toContainText("1 job release on hold");
  await expect(button("Publish job image")).toHaveCount(0);
  await expect(
    dialog.getByRole("link", { name: "View allowance" }),
  ).toBeVisible();
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("Automatic release");
  await expect(dialog).not.toContainText("Force applied");
  await dialog.getByText("Push history").click();
  await expect(dialog.getByRole("listitem")).toHaveText(
    /bbbbbbbb.*Allowance exhausted/,
  );
  expect(host.workload.vms.size).toBe(0);
  const scope = { serviceId, projectId: 607, requestId: randomUUID() };
  const status = await page.request.get(
    origin + "/api/trpc/project.releaseStatus",
    {
      params: { input: JSON.stringify({ json: scope }) },
    },
  );
  const { selection, provenance } = (await status.json()).result.data.json;
  const replay = await page.request.post(
    origin + "/api/trpc/project.requestRelease",
    {
      headers: { Origin: origin },
      data: {
        json: {
          ...scope,
          selection,
          requestId: provenance.releaseId,
          buildOnly: true,
        },
      },
    },
  );
  expect(replay.status()).toBe(404);
});
