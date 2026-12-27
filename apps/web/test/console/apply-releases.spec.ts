import { expect } from "@playwright/test";
import { command } from "../../tests/owner-command.mjs";
import { openConsole, ownerConnection, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "apply",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(120_000);

test("the owner CLI shows the same warnings and preserves the operation on retry", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_command";
  const serviceId = crypto.randomUUID();
  const commit = "a".repeat(40);
  await db.exec(`
    INSERT INTO "Projects" (id,name,"userId","createdBy")
      VALUES (605,'Office','user_command','user_command');
    INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_command','user_command',456,'completed');
  `);
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,605,'Invoices','job','user_command')`,
    [serviceId],
  );
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Invoices").click();
  await button("Save hardware").click();
  await button("Source for Invoices").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();

  const credentials = await ownerConnection(page, origin);
  const apply = (id: string, ...flags: string[]) =>
    command("apply", ["605", serviceId, id, commit, ...flags], credentials);
  const first = crypto.randomUUID();
  const ordinary = await apply(first);
  expect(ordinary.code).toBe(0);
  expect(JSON.parse(ordinary.stdout)).toMatchObject({
    requestId: first,
    commit,
    state: "waiting",
    decision: "apply",
  });
  await button("Release Invoices").click();
  await expect(dialog.getByRole("status")).toHaveText("Waiting for capacity");
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  const prior = crypto.randomUUID();
  const backend = crypto.randomUUID();
  // This saved size is verified for jobs only. A linked API cannot use it.
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy",source,hardware)
     SELECT $1,605,'Ledger','backend','user_command',source,hardware
     FROM "ProjectServices" WHERE id=$2`,
    [backend, serviceId],
  );
  await db.query(
    `INSERT INTO "ResourceStarts"
     ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan,release,"createdAt")
     SELECT p."userId",$1,p.id,p."productionEnvironmentId",s.id,'build',s.hardware,'released',now(),'Free',$2::jsonb,now()-interval '1 day'
     FROM "Projects" p JOIN "ProjectServices" s ON p.id=s."projectId" WHERE s.id=$3`,
    [
      prior,
      JSON.stringify({
        id: prior,
        compatibilityHold: {
          id: crypto.randomUUID(),
          dependencies: { [backend]: crypto.randomUUID() },
        },
      }),
      serviceId,
    ],
  );
  const id = crypto.randomUUID();
  const prompt = await apply(id);
  expect(prompt.code).toBe(2);
  const warning = JSON.parse(prompt.stdout);
  expect(warning).toMatchObject({
    requestId: id,
    commit,
    decision: "force",
    held: 1,
  });
  await expect(dialog).toContainText(warning.warnings[0]);
  expect((await apply(id, "--force")).code).toBe(1);
  expect((await apply(id, "--acknowledge", warning.review)).code).toBe(1);
  expect(
    (await apply(crypto.randomUUID(), "--force", warning.review)).code,
  ).toBe(1);
  const submit = () => apply(id, "--force", warning.review);
  const replies = await Promise.all([submit(), submit()]);
  for (const reply of replies) {
    expect(reply.code).toBe(0);
    expect(JSON.parse(reply.stdout)).toMatchObject({
      requestId: id,
      state: "waiting",
      decision: "force",
    });
  }
  await page.reload();
  await button("Release Invoices").click();
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText(id);
  await expect(dialog).toContainText("1 job release on hold");
  await button("Cancel build").click();
  await expect(dialog.getByRole("status")).toHaveText("Build cancelled");
  expect(JSON.parse((await submit()).stdout)).toMatchObject({
    state: "released",
    status: "Build cancelled",
  });
  await button("Close dialog").click();
  await button("Release Ledger").click();
  await expect(dialog).toContainText(
    "Older jobs may be incompatible with this API",
  );
  await expect(dialog).toContainText("Choose an available size in Hardware");
  await expect(button("Build and run")).toHaveCount(0);
  const args = ["605", backend, crypto.randomUUID(), commit];
  const change = await command("apply", args, credentials);
  expect(change.code).toBe(2);
  const { review, warnings } = JSON.parse(change.stdout);
  await expect(dialog).toContainText(warnings[0]);
  const denied = await command(
    "apply",
    [...args, "--force", review],
    credentials,
  );
  expect(denied.code).toBe(1);
  expect(denied.stderr).toContain("This size is unavailable");
  await page.reload();
  await button("Release Ledger").click();
  await expect(dialog.getByRole("status")).toHaveText("Not running");
  await expect(dialog).toContainText("1 job release on hold");
  await expect(dialog.getByText("Provenance")).toHaveCount(0);
  host.permissions.add("admin");
  const inspector = await browser.newPage();
  try {
    await openConsole(inspector, origin);
    await inspector.goto(origin + "/admin?audit=release");
    const history = inspector.getByRole("region", { name: "Audit history" });
    await expect(history.getByText("Force apply requested")).toHaveCount(1);
    await expect(history).toContainText("Release requested");
    await expect(history).not.toContainText(commit);
    await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=605`);
    await inspector.reload();
    await expect(history).toContainText("No matching events");
  } finally {
    await inspector.close();
    host.permissions.clear();
  }
  expect((await submit()).code).toBe(1);
});

test("force publishes a new job image without running tasks or resuming a held release", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  await seed(db, host, 8000);
  const serviceId = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id, "projectId", name, kind, "createdBy")
     VALUES ($1, 501, 'Receipts', 'job', 'user_capacity')`,
    [serviceId],
  );
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Receipts").click();
  await button("Save hardware").click();
  await button("Secrets for Receipts").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(crypto.randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Receipts").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Receipts").click({ timeout: 5000 });
  await button("Publish job image").click();
  const status = dialog.getByRole("status");
  await expect(status).toHaveText("Job image published", { timeout: 25000 });
  const original = host.releases.digest;
  expect(original).toMatch(/^sha256:/);
  await button("Close dialog").click();

  // An older job release is already held by the compatibility workflow.
  await db.query(
    `UPDATE "ResourceStarts" SET release = jsonb_set(release, '{compatibilityHold}', $2::jsonb)
     WHERE "serviceId"=$1 AND workload='build'`,
    [serviceId, JSON.stringify({ id: crypto.randomUUID(), dependencies: {} })],
  );
  await button("Source for Receipts").click();
  await dialog.getByLabel("Use default branch").uncheck();
  await dialog.getByLabel("Deployed branch").fill("release/api");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 375, height: 812 });
  await button("Release Receipts").click();
  await expect(dialog).toContainText("1 job release on hold");
  await expect(dialog).toContainText("Older jobs may be incompatible");
  const force = dialog.getByRole("checkbox", { name: "Force apply" });
  await expect(button("Publish job image")).toBeDisabled();
  await force.check();
  const target = { projectId: 501, serviceId, requestId: crypto.randomUUID() };
  const review = await page.request.get(
    origin + "/api/trpc/project.releaseStatus",
    {
      params: { input: JSON.stringify({ json: target }) },
    },
  );
  const { selection, proposal } = (await review.json()).result.data.json;
  const attempt = (changes: object) =>
    page.request.post(origin + "/api/trpc/project.requestRelease", {
      headers: { Origin: origin },
      data: {
        json: {
          ...target,
          selection,
          review: proposal.review,
          decision: "force",
          buildOnly: true,
          ...changes,
        },
      },
    });
  expect((await attempt({ decision: "acknowledge" })).status()).toBe(409);
  expect((await attempt({ requestId: crypto.randomUUID() })).status()).toBe(
    409,
  );
  expect((await attempt({ buildOnly: false })).status()).toBe(409);
  expect((await attempt({ resume: true })).status()).toBe(400);
  expect((await attempt({ projectId: 2 })).status()).toBe(404);

  // Same selection, same number of holds, different dependency version.
  await db.query(
    `UPDATE "ResourceStarts"
     SET release = jsonb_set(release, '{compatibilityHold,dependencies}', $2::jsonb)
     WHERE "serviceId"=$1 AND workload='build'`,
    [serviceId, JSON.stringify({ [crypto.randomUUID()]: crypto.randomUUID() })],
  );
  expect((await attempt({})).status()).toBe(409);
  await expect(force).not.toBeChecked();
  await expect(button("Publish job image")).toBeDisabled();
  expect(host.releases.digest).toBe(original);
  await force.check();
  // Lose both the committed reply and the immediate status check. A later
  // poll must reconcile the request without asking the owner to force again.
  let saved = "";
  let missedStatus = false;
  await page.route(
    "**/api/trpc/project.requestRelease*",
    async (route) => {
      const reply = await route.fetch();
      saved = (await reply.json())[0].result.data.json.requestId;
      await page.route(
        "**/api/trpc/project.releaseStatus*",
        async (check) => {
          missedStatus = true;
          await check.abort();
        },
        { times: 1 },
      );
      await route.abort();
    },
    { times: 1 },
  );
  await button("Publish job image").click();
  await expect
    .poll(() => host.releases.digest, { timeout: 25000 })
    .not.toBe(original);
  await expect(status).toHaveText("Job image published", { timeout: 15000 });
  expect(missedStatus).toBe(true);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(force).not.toBeChecked();
  await expect(button("Publish job image")).toBeDisabled();
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText(saved);
  await page.reload();
  await button("Release Receipts").click();
  await expect(dialog).toContainText("1 job release on hold");
  await dialog.getByText("Provenance").click();
  await expect(dialog).toContainText(saved);
  await expect(dialog).toContainText("Force applied");
  await expect(dialog).toContainText(host.releases.digest);
  await expect(dialog).toContainText("b".repeat(40));
  expect(host.workload.vms.size).toBe(0);
  expect((await page.request.get(host.releases.url)).status()).toBe(503);

  // Neither an unavailable node nor an exhausted owner can be forced.
  const published = host.releases.digest;
  await db.exec(`UPDATE "WorkloadNodes" SET "revokedAt"=now()`);
  await force.check();
  await button("Publish job image").click();
  await expect(status).toHaveText("Waiting for capacity");
  await button("Cancel build").click();
  await expect(status).toHaveText("Build cancelled");
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect(dialog).toContainText("Compute is paused");
  await expect(force).toHaveCount(0);
  const credentials = await ownerConnection(page, origin);
  const args = ["501", serviceId, crypto.randomUUID(), "b".repeat(40)];
  const prompt = await command("apply", args, credentials);
  expect(prompt.code).toBe(2);
  const denied = await command(
    "apply",
    [...args, "--force", JSON.parse(prompt.stdout).review],
    credentials,
  );
  expect(denied.code).toBe(1);
  expect(JSON.parse(denied.stdout)).toMatchObject({
    state: "rejected",
    reason: "allowance",
  });
  await expect(status).toHaveText("Compute allowance exhausted");
  await page.reload();
  await button("Release Receipts").click();
  await expect(status).toHaveText("Compute allowance exhausted");
  await expect(dialog).toContainText("1 job release on hold");
  // Restore allowance before checking that a stale owner's action is denied.
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0
    WHERE "ownerId"='user_capacity'`);
  await force.check();
  await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
  await button("Publish job image").click();
  await expect(dialog).toContainText("Release status unavailable");
  expect((await attempt({})).status()).toBe(404);
  expect(host.releases.digest).toBe(published);
  expect(host.workload.vms.size).toBe(0);
});
