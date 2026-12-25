import { expect } from "@playwright/test";
import { ownerTasks } from "@nmt/jobs/owner";
import { command } from "../../tests/owner-command.mjs";
import { seed } from "./capacity-fixture";
import {
  flagExternalChange,
  openConsole,
  ownerConnection,
  test,
} from "./fixture";

test.use({
  integrations: "clients",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("the owner publishes, submits, reviews a forced change and cancels the original run from clients", async ({
  page,
  browser,
  consoleApp: { db, host, origin },
}) => {
  test.setTimeout(180_000);
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed');
    INSERT INTO "ProjectServices" ("projectId",name,kind,"createdBy")
    VALUES (501,'Reports','job','user_capacity');`);
  host.releases.files = {
    "tasks/greet.ts": `import {task} from "@nmt/jobs";
      export const sync = task({id:"sync",run(){return 42}});`,
  };
  await openConsole(page, origin);
  const credentials = await ownerConnection(page, origin);
  const owner = ownerTasks(credentials);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const reopen = async () => {
    await page.reload();
    await button("Release Reports").click();
  };
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await page.setViewportSize({ width: 375, height: 812 });
  await dialog
    .getByText("CLI and SDK", { exact: true })
    .click({ timeout: 5000 });
  const projectId = Number(await dialog.getByLabel("Project ID").innerText());
  const serviceId = await dialog.getByLabel("Service ID").innerText();
  const commit = "a".repeat(40);
  const apply = (id: string, ...flags: string[]) =>
    command(
      "apply",
      [String(projectId), serviceId, id, commit, ...flags],
      credentials,
    );
  const first = crypto.randomUUID();
  expect((await apply(first)).code).toBe(0);
  await expect(dialog.getByText(/^Current version 1/)).toBeVisible({
    timeout: 25000,
  });
  const environmentId = await dialog.getByLabel("Environment ID").innerText();
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  const submission = {
    projectId,
    serviceId,
    environmentId,
    taskId: "sync",
    payload: { page: 2 },
    idempotencyKey: crypto.randomUUID(),
  };
  const submitted = await command("tasks", ["submit"], {
    ...credentials,
    submission,
  });
  expect(submitted.code).toBe(0);
  const run = JSON.parse(submitted.stdout);
  await reopen();
  await expect(runs).toContainText(run.id);
  await expect(runs).toContainText("sync · Queued · Version 1");
  expect(await owner.status(run.id)).toMatchObject({
    releaseId: first,
    canCancel: true,
  });

  const second = crypto.randomUUID();
  const stale = await apply(second);
  expect(stale.code).toBe(2);
  await flagExternalChange(page, 1);
  await expect(runs).toContainText("External API changed");
  expect(
    (await apply(second, "--force", JSON.parse(stale.stdout).review)).code,
  ).toBe(1);
  const prompt = await apply(second);
  expect(prompt.code).toBe(2);
  const review = JSON.parse(prompt.stdout);
  expect(review).toMatchObject({ decision: "force", held: 1 });
  await expect(dialog).toContainText(review.warnings[0]);
  await refresh();
  const force = () => apply(second, "--force", review.review);
  expect((await force()).code).toBe(0);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await reopen();
  await dialog.getByText("Provenance", { exact: true }).click();
  await expect(dialog).toContainText("Force applied");
  await expect(dialog).toContainText(second);
  await expect(runs).toContainText("sync · Paused · Version 1");
  await expect(runs).toContainText("External API changed");
  await expect(runs).toContainText("Version 2 was published");
  expect(JSON.parse((await force()).stdout)).toMatchObject({
    requestId: second,
    decision: "force",
    state: "released",
  });
  const status = await command("tasks", ["status", run.id], credentials);
  expect(JSON.parse(status.stdout)).toMatchObject({
    releaseId: first,
    retryHold: "compatibility",
    externalChange: true,
    heldByVersion: 2,
  });
  expect(await owner.submit(submission)).toEqual(run);
  await expect(
    owner.submit({ ...submission, payload: null }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(runs.locator(":scope > li")).toHaveCount(1);

  const other = await browser.newPage();
  host.identity.id = "user_other";
  try {
    await openConsole(other, origin);
    await other.goto(origin + "/projects");
    await expect(
      other.getByRole("button", { name: "Release Reports" }),
    ).toHaveCount(0);
    const foreign = ownerTasks(await ownerConnection(other, origin));
    await expect(foreign.submit(submission)).rejects.toMatchObject({
      status: 404,
    });
    await expect(foreign.status(run.id)).rejects.toMatchObject({ status: 404 });
    await expect(foreign.cancel(run.id)).rejects.toMatchObject({ status: 404 });
  } finally {
    host.identity.id = "user_capacity";
    await other.close();
  }
  const fresh = { ...submission, idempotencyKey: crypto.randomUUID() };
  const next = await owner.submit(fresh);
  expect(next.version).toBe(2);
  await expect(runs).toContainText("sync · Queued · Version 2");
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_capacity'`);
  await expect(runs).toContainText("Compute allowance used up");
  await expect(
    owner.submit({ ...fresh, idempotencyKey: crypto.randomUUID() }),
  ).rejects.toMatchObject({
    status: 429,
    account: "/account",
  });
  expect(await owner.submit(fresh)).toEqual(next);
  expect((await owner.status(next.id)).retryHold).toBe("allowance");
  const third = crypto.randomUUID();
  const exhausted = await apply(third);
  expect(exhausted.code).toBe(2);
  const denied = await apply(
    third,
    "--force",
    JSON.parse(exhausted.stdout).review,
  );
  expect(denied.code).toBe(1);
  expect(JSON.parse(denied.stdout)).toMatchObject({
    requestId: third,
    state: "rejected",
    reason: "allowance",
  });
  const cancel = await command("tasks", ["cancel", run.id], credentials);
  expect(JSON.parse(cancel.stdout)).toMatchObject({
    id: run.id,
    status: "cancelled",
  });
  expect(await owner.cancel(run.id)).toMatchObject({
    status: "cancelled",
    canCancel: false,
  });
  await reopen();
  await expect(dialog.getByRole("status")).toHaveText(
    "Compute allowance exhausted",
  );
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible();
  await expect(runs).toContainText("sync · Cancelled · Version 1");
  await expect(runs).toContainText("sync · Paused · Version 2");
  await expect(runs.locator(":scope > li")).toHaveCount(2);
  await expect(dialog).toContainText("1 job release on hold");
  await page.goto(origin + "/account");
  await expect(page.getByRole("region", { name: "Task queue" })).toContainText(
    "1 of 100 slots",
  );
  expect(host.workload.vms.size).toBe(0);
  expect(host.releases.assigned.size).toBe(0);
});
