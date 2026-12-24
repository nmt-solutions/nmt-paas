import { expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "replacement",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("an API replacement must become ready before production or compatibility changes", async ({
  page,
  consoleApp,
}) => {
  test.setTimeout(210000);
  const { db, host, origin } = consoleApp;
  const refreshCapacity = await seed(db, host, 8000);
  // Every backend, including a failed candidate, reports its own 12 s
  // interval. A build is 3 s even if its publication is replayed.
  host.workload.elapsed = (scope) =>
    scope.workload === "build" ? 3000 : 12000;
  const api = randomUUID();
  const job = randomUUID();
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
    VALUES ($1,501,'Ledger','backend','user_capacity'), ($2,501,'Receipts','job','user_capacity')`,
    [api, job],
  );
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const response = async () =>
    (await page.request.get(host.releases.url)).text();
  await button("Hardware for Ledger").click();
  await button("Save hardware").click();
  await button("Secrets for Ledger").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Ledger").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Ledger").click();
  await button("Build and run").click();
  await expect(status).toHaveText("Running", { timeout: 30000 });
  expect(await response()).toBe("Store at aaaaaaaa");
  const [original] = host.workload.vms.values();
  const prior = original!.release!.id;
  const linked = { [api]: prior };
  const affected = [randomUUID(), randomUUID()];
  const published = { releaseId: randomUUID(), version: 2 };
  for (const record of [
    {
      id: affected[0]!,
      compatibilityHold: {
        id: randomUUID(),
        dependencies: linked,
        jobRelease: published,
      },
    },
    { id: affected[1]!, apiDependencies: linked },
    { id: randomUUID(), apiDependencies: { [randomUUID()]: prior } },
  ]) {
    await db.query(
      `INSERT INTO "ResourceStarts"
    ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan,release)
    SELECT p."userId",$1,p.id,p."productionEnvironmentId",$2,'build',s.hardware,'released',now(),'Free',$3::jsonb
    FROM "Projects" p JOIN "ProjectServices" s ON p.id=s."projectId" WHERE s.id=$4`,
      [record.id, job, JSON.stringify(record), api],
    );
  }
  // A disposable mailbox reads the committed requests. It never sends mail.
  const mailbox = async () => {
    const result = await db.query<{
      ownerId: string;
      requestId: string;
      transition: string;
      releaseId: string;
      heldReleaseIds: string[];
    }>(`SELECT "ownerId","requestId",transition,"releaseId","heldReleaseIds"
      FROM "ApiReviewEmailOutbox" ORDER BY "createdAt"`);
    return result.rows.map((row) => ({
      ...row,
      heldReleaseIds: row.heldReleaseIds.sort(),
    }));
  };
  const reviewId = randomUUID();
  const review = async () => {
    const reply = await page.request.get(
      origin + "/api/trpc/project.releaseStatus",
      {
        params: {
          input: JSON.stringify({
            json: { serviceId: job, projectId: 501, requestId: reviewId },
          }),
        },
      },
    );
    expect(reply.ok()).toBe(true);
    return (await reply.json()).result.data.json.proposal.review;
  };
  const before = await review();
  await button("Close dialog").click();
  await consoleApp.setBranchHead("b".repeat(40));
  await button("Source for Ledger").click();
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Ledger").click();
  await expect(dialog).toContainText("1 job release on hold");
  await expect(dialog).toContainText("b".repeat(40));
  const scope = { serviceId: api, projectId: 501, requestId: randomUUID() };
  const preview = await page.request.get(
    origin + "/api/trpc/project.releaseStatus",
    {
      params: { input: JSON.stringify({ json: scope }) },
    },
  );
  const { selection, proposal } = (await preview.json()).result.data.json;
  for (const buildOnly of [true, false]) {
    const altered = await page.request.post(
      origin + "/api/trpc/project.requestRelease",
      {
        headers: { Origin: origin },
        data: {
          json: {
            ...scope,
            selection,
            decision: "force",
            buildOnly,
            review: buildOnly ? proposal.review : proposal.buildOnlyReview,
          },
        },
      },
    );
    expect(altered.status()).toBe(409);
  }
  host.releases.starting = "b".repeat(40);
  const replace = async () => {
    await refreshCapacity();
    await dialog.getByRole("checkbox", { name: "Force apply" }).check();
    await expect(button("Build only")).toBeEnabled();
    await button("Build and replace").click({ timeout: 4000 });
  };
  await replace();
  await expect(status).toHaveText("Checking readiness", { timeout: 30000 });
  await expect(dialog).toContainText("Serving aaaaaaaa");
  expect(await response()).toBe("Store at aaaaaaaa");
  const candidate = Array.from(host.workload.vms.values()).find(
    (vm) => vm.executionId !== original!.executionId,
  )!;
  expect(candidate.leaseExpiresAt - candidate.issuedAt).toBe(180000);
  expect(candidate.release!.slot).not.toBe(original!.release!.slot);
  // Expire the saved readiness timer without advancing the independent node lease.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{readyBy}','1')
    WHERE execution->>'executionId'=$1`,
    [candidate.executionId],
  );
  await expect(status).toHaveText("Readiness timed out", { timeout: 10000 });
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Readiness timed out");
  await expect(dialog).toContainText("Serving aaaaaaaa");
  expect(await response()).toBe("Store at aaaaaaaa");
  expect([...host.workload.vms.keys()]).toEqual([original!.executionId]);
  expect(await review()).toBe(before);
  expect(await mailbox()).toEqual([]);
  await page.goto(origin + "/account");
  const notices = page.getByRole("list", { name: "Notifications" });
  await expect(notices).toContainText("Ledger entered production");
  const timeout = notices
    .getByRole("listitem")
    .filter({ hasText: "Ledger readiness timed out" });
  await expect(timeout).toHaveCount(1);
  await timeout.getByRole("link", { name: "Check service" }).click();
  await expect(status).toHaveText("Readiness timed out");
  await button("Close dialog").click();
  await expect(page).toHaveURL(origin + "/projects");
  await button("Release Ledger").click();

  // Lose readiness only after the replacement actually receives traffic.
  host.releases.starting = "";
  await replace();
  await expect(status).toHaveText("Verifying release", { timeout: 30000 });
  expect(await response()).toBe("Store at bbbbbbbb");
  host.releases.starting = "b".repeat(40);
  const promoted = Array.from(host.workload.vms.values()).find(
    (vm) => vm.executionId !== original!.executionId,
  )!;
  const changed = await review();
  expect(changed).not.toBe(before);
  await expect(dialog).toContainText("2 job releases on hold");
  await expect(status).toHaveText("Rolled back", { timeout: 20000 });
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Rolled back");
  await expect(dialog).toContainText("Serving aaaaaaaa");
  await expect(dialog).toContainText("2 job releases on hold");
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText("Serving release " + prior);
  expect(await review()).not.toBe(changed);
  expect(await review()).not.toBe(before);
  const cutover = {
    ownerId: "user_capacity",
    requestId: promoted.requestId,
    transition: "cutover",
    releaseId: promoted.release!.id,
    heldReleaseIds: [...affected].sort(),
  };
  expect(await mailbox()).toEqual([
    cutover,
    { ...cutover, transition: "rollback", releaseId: prior },
  ]);
  const held = await db.query(
    `SELECT release->'compatibilityHold' AS hold
    FROM "ResourceStarts" WHERE "requestId"=$1`,
    [affected[0]],
  );
  expect(held.rows[0]).toMatchObject({
    hold: { jobRelease: published, dependencies: linked },
  });
  expect(await response()).toBe("Store at aaaaaaaa");
  expect([...host.workload.vms.keys()]).toEqual([original!.executionId]);

  // The start reply is lost, then cancellation also loses its reply. A
  // retry must use the same guest and retain the old route and capacity.
  const afterRollback = await review();
  host.releases.beforeReady = async (scope) => {
    host.workload.failure = "lost-start";
    // A heartbeat from the serving guest can consume a global failure.
    // Drop only the stop reply for this replacement.
    host.loseReply.add(scope.executionId);
  };
  await replace();
  await expect(status).toHaveText("Recovery required", { timeout: 30000 });
  expect(await response()).toBe("Store at aaaaaaaa");
  expect(host.workload.vms.size).toBe(2);
  await expect(button("Stop service")).toHaveCount(0);
  await button("Cancel replacement").click({ timeout: 5000 });
  await expect.poll(() => host.loseReply.size).toBe(0);
  await expect.poll(() => host.workload.vms.size).toBe(1);
  await page.reload();
  await button("Release Ledger").click();
  await expect(status).toHaveText("Recovery required");
  await expect(button("Build and replace")).toHaveCount(0);
  await button("Check replacement").click();
  await expect(status).toHaveText("Start cancelled");
  await dialog.getByText("Service log").click();
  const serviceLog = dialog.getByRole("list", { name: "Service log" });
  await expect(serviceLog.getByRole("listitem").first()).toContainText(
    "bbbbbbbb · Port 8080 · Start cancelled",
  );
  await expect(serviceLog).toContainText("aaaaaaaa · Port 8080 · Serving");
  await dialog.getByText("Service log").click();
  expect(await response()).toBe("Store at aaaaaaaa");
  expect(await review()).toBe(afterRollback);
  expect(await mailbox()).toHaveLength(2);

  host.releases.beforeReady = undefined;
  host.releases.starting = "";
  host.workload.failure = null;
  await replace();
  await expect(status).toHaveText("Verifying release", { timeout: 30000 });
  expect(await response()).toBe("Store at bbbbbbbb");
  const beforeManualRollback = await review();
  await button("Roll back").click();
  await expect(status).toHaveText("Rolled back", { timeout: 15000 });
  expect(await response()).toBe("Store at aaaaaaaa");
  expect(await review()).not.toBe(beforeManualRollback);
  expect((await mailbox()).map((row) => row.transition)).toEqual([
    "cutover",
    "rollback",
    "cutover",
    "rollback",
  ]);

  // The standby can lose its heartbeat while the dialog is still open.
  await replace();
  await expect(status).toHaveText("Verifying release", { timeout: 30000 });
  await expect(button("Roll back")).toBeVisible();
  const current = Array.from(host.workload.vms.values()).find(
    (vm) => vm.executionId !== original!.executionId,
  )!;
  expect(await response()).toBe("Store at bbbbbbbb");
  const duringVerification = await review();
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}','1')
    WHERE execution->>'executionId'=$1`,
    [original!.executionId],
  );
  const staleRollback = await page.request.post(
    origin + "/api/trpc/project.controlRelease",
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId: 501,
          serviceId: api,
          requestId: current.requestId,
          releaseId: current.release!.id,
          build: false,
          action: "stop",
          intent: "rollback",
        },
      },
    },
  );
  expect(staleRollback.status()).toBe(409);
  await expect(button("Roll back")).toHaveCount(0);
  expect(await response()).toBe("Store at bbbbbbbb");
  await expect(status).toHaveText("Running", { timeout: 20000 });
  expect([...host.workload.vms.keys()]).toEqual([current.executionId]);
  expect(await response()).toBe("Store at bbbbbbbb");
  expect(await review()).toBe(duringVerification);

  // Restarting the promoted slot keeps the same release and job holds.
  await refreshCapacity();
  await button("Restart service").click();
  await expect
    .poll(() => [...host.workload.vms.values()][0]?.generation, {
      timeout: 15000,
    })
    .toBeGreaterThan(current.generation);
  await expect(status).toHaveText("Running", { timeout: 15000 });
  const [restarted] = host.workload.vms.values();
  expect([...host.workload.vms.keys()]).toEqual([restarted!.executionId]);
  expect(restarted!.release).toEqual(current.release);
  expect(restarted!.volumeId).toBe(current.volumeId);
  expect(await mailbox()).toHaveLength(5);
  expect(await response()).toBe("Store at bbbbbbbb");
  expect(await review()).toBe(duringVerification);
  await button("Stop service").click();
  await expect(status).toHaveText("Service stopped");
  const plan = await page.request.get(origin + "/api/trpc/account.plan");
  const { usage } = (await plan.json()).result.data.json;
  // Six builds, six overlapping runtimes and one fresh restart.
  expect(usage.usedMilliCuMs).toBe(60_000_000);
  expect(usage.projects[0].resources).toEqual([
    {
      serviceId: api,
      name: "Ledger",
      workload: "backend",
      usedMilliCuMs: 42_000_000,
    },
    {
      serviceId: api,
      name: "Ledger",
      workload: "build",
      usedMilliCuMs: 18_000_000,
    },
  ]);
});
