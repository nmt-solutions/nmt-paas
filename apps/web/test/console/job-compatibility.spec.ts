import { expect } from "@playwright/test";
import {
  deliverWhileHeld,
  flagExternalChange,
  openConsole,
  resumeVersion,
  test,
} from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "jobCompatibility",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("force apply invalidates an in-flight review and holds survive email and allowance recovery", async ({
  page,
  consoleApp,
  browser,
}) => {
  test.setTimeout(240000);
  const { db, host, tasks } = consoleApp;
  let { origin } = consoleApp;
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity');`);
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const sync = task({id:"sync",run(){return 42}});`,
  };
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const history = dialog.getByRole("list", { name: "Job releases" });
  const toggle = dialog.getByText("Release history", { exact: true });
  const first = history.getByText(/^Version 1 ·/);
  const publish = button("Publish job image");
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await publish.click();
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 25000,
  });
  await button("Run sync").click();
  await button("Submit run").click();
  await expect(runs).toContainText("sync · Queued · Version 1");
  const id = await runs.locator("code").innerText();
  const deadline = await runs.getByText(/^Deadline/).innerText();
  await toggle.click();
  await first.click();
  const flag = button("Flag external API change");
  await expect(flag).toBeVisible();
  await flag.click();
  await expect(runs).toContainText("External API changed");
  await expect(first).toContainText("On hold");
  await deliverWhileHeld(consoleApp, id);
  await toggle.click();

  // Hold an authentic approval at the browser boundary. The exact same
  // decision must fail for another owner now and for this owner after Apply.
  const stale = await page.context().newPage();
  const change = "**/api/trpc/project.changeJobCompatibility**";
  let releaseApproval!: () => void;
  const pending = new Promise<void>((resolve) => {
    releaseApproval = resolve;
  });
  try {
    await stale.goto(origin + "/projects");
    await stale.getByRole("button", { name: "Release Reports" }).click();
    await stale.getByText("Release history", { exact: true }).click();
    const releases = stale.getByRole("list", { name: "Job releases" });
    await releases.getByText(/^Version 1 ·/).click();
    const approval = releases.getByLabel("I reviewed version 1 for production");
    await approval.check();
    await stale.route(change, async (route) => {
      await pending;
      await route.continue();
    });
    const sent = stale.waitForRequest(change);
    const approve = releases.getByRole("button", { name: "Resume version 1" });
    await approve.click();
    const request = await sent;
    const foreign = await browser.newPage();
    try {
      host.identity.id = "user_foreign_reviewer";
      await openConsole(foreign, origin);
      await foreign.goto(origin + "/projects");
      await expect(
        foreign.getByRole("heading", { name: "No projects yet" }),
      ).toBeVisible();
      await expect(
        foreign.getByRole("button", { name: "Release Reports" }),
      ).toHaveCount(0);
      const denied = await foreign.request.post(request.url(), {
        headers: { Origin: origin },
        data: request.postDataJSON(),
      });
      expect(denied.status()).toBe(404);
    } finally {
      host.identity.id = "user_capacity";
      await foreign.close();
    }
    await deliverWhileHeld(consoleApp, id);
    await dialog.getByLabel("Force apply").check();
    await publish.click();
    await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
      timeout: 25000,
    });
    const rejected = stale.waitForResponse(change);
    releaseApproval();
    expect((await rejected).status()).toBe(409);
    await expect(releases.getByRole("alert")).toContainText(
      "Review the current release details and try again.",
    );
    await expect(approval).not.toBeChecked();
    await expect(approve).toBeDisabled();
    await deliverWhileHeld(consoleApp, id);
  } finally {
    releaseApproval();
    await stale.close();
  }
  await expect(runs).toContainText("Version 2 was published");
  await expect(runs).toContainText("External API changed");
  await page.goto(origin + "/account");
  const notices = page.getByRole("list", { name: "Notifications" });
  const review = notices.getByRole("listitem").filter({
    hasText: "Reports published version 2",
  });
  await expect(review).toHaveCount(1);
  await expect(review).toContainText("Email pending");
  await expect(review).toContainText("Version 1");
  const mail = consoleApp.mail!;
  await expect.poll(() => mail.messages.length, { timeout: 15000 }).toBe(2);
  const index = mail.messages.findIndex(
    (item) => item.subject === "Review job compatibility",
  );
  expect(index).toBeGreaterThanOrEqual(0);
  const post = (event: ReturnType<typeof mail.event>) =>
    fetch(origin + "/api/email/webhook", event).then(
      (response) => response.status,
    );
  expect(await post(mail.event(index, "bounced", { altered: true }))).toBe(401);
  expect(await post(mail.event(1 - index, "delivered"))).toBe(200);
  const bounce = mail.event(index, "bounced");
  expect(await post(bounce)).toBe(200);
  await page.goto("about:blank");
  origin = await consoleApp.restart();
  expect(await post(bounce)).toBe(200);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + "/account");
  await expect(review).toContainText("Email bounced");
  await page.reload();
  await expect(review).toHaveCount(1);
  await expect(review).toContainText("Email bounced");
  await expect(notices).toContainText("Email delivered");
  expect(mail.messages.length).toBe(2);
  expect(
    await notices.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  const other = await browser.newPage();
  host.identity.id = "user_other_notifications";
  try {
    await openConsole(other, origin);
    await other.goto(origin + "/account");
    await expect(
      other.getByRole("heading", { name: "Free plan" }),
    ).toBeVisible();
    await expect(other.getByText("Reports published version 2")).toHaveCount(0);
    const attempt = await other.request.get(
      origin + "/api/trpc/account.notices",
      {
        params: {
          input: JSON.stringify({ json: { ownerId: "user_capacity" } }),
        },
      },
    );
    expect(attempt.status()).toBe(400);
  } finally {
    host.identity.id = "user_capacity";
    await other.close();
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await review.getByRole("link", { name: "Review Reports" }).click();
  await expect(runs).toContainText(deadline);
  await toggle.click();
  await first.click();
  await expect(history).toContainText("Version 2 was published", {
    timeout: 10000,
  });

  // The disposable mailbox can identify the release. Even an owner who
  // opened its review then must review a later external change again.
  const outbox = await db.query<{
    heldReleaseIds: string[];
    serviceId: string;
  }>(
    `SELECT "heldReleaseIds", "serviceId" FROM "JobReviewEmailOutbox"
       JOIN "JobReleases" USING ("ownerId","releaseId") WHERE "ownerId"='user_capacity'`,
  );
  const [releaseId] = outbox.rows[0]!.heldReleaseIds;
  await expect(history).toContainText("Release ID " + releaseId);
  const scope = { projectId: 501, serviceId: outbox.rows[0]!.serviceId };
  const previous = await page.request.get(
    origin + "/api/trpc/project.jobHistory",
    {
      params: { input: JSON.stringify({ json: scope }) },
    },
  );
  const versions = (await previous.json()).result.data.json;
  const old = versions.find(
    (row: { releaseId: string }) => row.releaseId === releaseId,
  );
  const decision = { json: { ...old.compatibility.target, action: "resume" } };
  const endpoint = origin + "/api/trpc/project.changeJobCompatibility";
  for (const changed of [{ ownerId: "user_capacity" }, { action: "force" }]) {
    const altered = await page.request.post(endpoint, {
      headers: { Origin: origin },
      data: { json: { ...decision.json, ...changed } },
    });
    expect(altered.status()).toBe(400);
  }
  const confirm = history.getByLabel("I reviewed version 1 for production");
  await confirm.check();
  const resume = button("Resume version 1");
  await expect(resume).toBeEnabled();
  await flag.click();
  await expect(flag).toBeEnabled();
  await expect(confirm).not.toBeChecked();
  await expect(resume).toBeDisabled();
  const link = await page.request.get(endpoint, {
    params: { input: JSON.stringify(decision) },
  });
  expect(link.status()).toBe(405);
  const replay = await page.request.post(endpoint, {
    headers: { Origin: origin },
    data: decision,
  });
  expect(replay.status()).toBe(409);
  await button("Close dialog").click();
  await expect(page).toHaveURL(origin + "/projects");
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText("sync · Paused · Version 1");
  await expect(runs).toContainText(deadline);
  await flagExternalChange(page, 2);
  await expect(dialog).toContainText("2 job releases on hold");

  const grant = await db.query<{ used: string }>(
    `SELECT "usedMilliCuMs"::text AS used FROM "MonthlyComputeGrants"
       WHERE "ownerId"='user_capacity'`,
  );
  const exhaust = () =>
    db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  const restore = () =>
    db.query(
      `
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$1
    WHERE "ownerId"='user_capacity'`,
      [grant.rows[0]!.used],
    );
  await exhaust();
  await deliverWhileHeld(consoleApp, id);
  await restore();
  await deliverWhileHeld(consoleApp, id);
  await expect(runs).toContainText("Compatibility review needed");
  await exhaust();
  await resumeVersion(page, 1);
  await expect(dialog).toContainText("1 job release on hold");
  await expect(runs).toContainText("Compute allowance used up");
  await deliverWhileHeld(consoleApp, id);
  await refresh();
  await restore();
  await tasks!.resume();
  await expect(runs).toContainText("sync · Succeeded · Version 1", {
    timeout: 55000,
  });
  await expect(runs).toContainText(id);
  expect(host.releases.assigned.size).toBe(1);
  expect(host.workload.vms.size).toBe(0);

  // Newer cancelled builds cannot hide an outstanding review.
  await db.query(
    `
    WITH cancelled AS (SELECT gen_random_uuid() AS id FROM generate_series(1,20))
    INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId",
      "serviceId",workload,hardware,state,deadline,plan,release)
    SELECT "ownerId",id,"projectId","environmentId","serviceId",workload,hardware,
      'released',now(),plan,jsonb_build_object('id',id,'commit',release->'commit')
    FROM "ResourceStarts" CROSS JOIN cancelled WHERE "requestId"=$1
  `,
    [releaseId],
  );
  await page.reload();
  await button("Release Reports").click();
  await toggle.click();
  await button("Older releases").click();
  const second = history.getByText(/^Version 2 ·/);
  await expect(second).toContainText("On hold");
  await expect(first).not.toContainText("On hold");
  await first.click();
  await expect(history.getByText(/^Reviewed for production/)).toBeVisible();
  await first.click();
  await second.click();
  await history.getByLabel("I reviewed version 2 for production").check();
  await button("Resume version 2").click();
  await expect(second).not.toContainText("On hold");
  await expect(dialog).not.toContainText("job release on hold");
  await expect(runs).toContainText("sync · Succeeded · Version 1");
});
