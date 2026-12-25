import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";

test.use({
  integrations: "jobReleases",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(220_000);

test("Apply and branch updates keep immutable job versions through failed publication", async ({
  page,
  request,
  consoleApp,
}) => {
  const { db, host, origin } = consoleApp;
  const refresh = await seed(db, host, 8000);
  const serviceId = crypto.randomUUID();
  const backend = crypto.randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,501,'Reports','job','user_capacity'),
            ($2,501,'Store API','backend','user_capacity')`,
    [serviceId, backend],
  );
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ('user_capacity','user_capacity',456,'completed')`);
  const push = pushClient(request, consoleApp);
  async function update(letter: string) {
    const commit = letter.repeat(40);
    await consoleApp.setBranchHead(commit);
    expect((await push(commit)).status()).toBe(202);
  }
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const reopen = async (version: number) => {
    await page.reload();
    const reports = page.getByRole("group", { name: "Reports", exact: true });
    await expect(
      reports.getByText(`Version ${version}`, { exact: true }),
    ).toBeVisible();
    await button("Release Reports").click();
  };
  const status = dialog.getByRole("status");
  const history = dialog.getByRole("list", { name: "Job releases" });
  const current = dialog.getByText(/^Current version /);
  const consumer = dialog.getByRole("checkbox", {
    name: "Store API",
    exact: true,
  });
  const publish = button("Publish job image");
  host.releases.files = {
    "tasks/daily.ts":
      'import {task} from "@nmt/jobs"; export const send = task({id:"daily",run(){return 1}})',
  };
  await openConsole(page, origin);
  await page.goto(origin + "/projects");
  await button("Source for Reports").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await expect(dialog).toBeHidden();
  await button("Release Reports").click();
  await publish.click();
  await expect(status).toHaveText("Job image published", { timeout: 25000 });
  const firstImage = host.releases.digest;
  await expect(current).toHaveText("Current version 1 · aaaaaaaa");
  await consumer.click();
  await expect(consumer).toBeChecked();
  await expect(consumer).toBeEnabled();
  await reopen(1);
  await expect(consumer).toBeChecked();
  await expect(publish).toBeDisabled();
  await expect(history).toBeHidden();
  await dialog.getByText("Release history", { exact: true }).click();
  const rows = history.getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await rows
    .first()
    .getByText(/Version 1/)
    .click();
  await expect(history).toContainText(firstImage);
  await expect(history).toContainText("a".repeat(40));
  await expect(history).toContainText("tasks/daily.ts#send");
  const firstRelease = await history.getByText(/^Release ID /).innerText();
  const firstArchive = await history.getByText(/^Source archive /).innerText();
  expect(firstRelease).toMatch(/^Release ID [a-f0-9-]{36}$/);
  expect(firstArchive).toMatch(/^Source archive (sha256:)?[a-f0-9]{64}$/);

  const scope = { projectId: 501, serviceId, requestId: crypto.randomUUID() };
  async function releaseStatus() {
    const response = await page.request.get(
      origin + "/api/trpc/project.releaseStatus",
      { params: { input: JSON.stringify({ json: scope }) } },
    );
    return (await response.json()).result.data.json;
  }
  const review = await releaseStatus();
  const target = {
    ownerId: "user_capacity",
    projectId: 501,
    environmentId: review.registration.target.environmentId,
    serviceId,
    taskId: "daily",
  };
  const submission = {
    ...target,
    runId: crypto.randomUUID(),
    origin: { kind: "submission", consumerId: backend } as const,
  };
  const occurrence = {
    ...target,
    runId: crypto.randomUUID(),
    origin: { kind: "schedule", scheduleId: crypto.randomUUID() } as const,
  };
  const { taskRelease } = host.releases;
  const first = await taskRelease({ action: "pin", input: submission });
  expect(first).toMatchObject({
    releaseId: firstRelease.slice("Release ID ".length),
    version: 1,
    image: firstImage,
    archive: firstArchive.slice("Source archive ".length),
    commit: "a".repeat(40),
    task: { id: "daily", module: "tasks/daily.ts", exportName: "send" },
  });
  await expect(
    taskRelease({ action: "rollback", input: occurrence }),
  ).rejects.toThrow("Rollback");
  expect(await taskRelease({ action: "read", input: occurrence })).toBeNull();

  host.releases.files = {
    "tasks/new.js":
      'import {task} from "@nmt/jobs"; export const next = task({id:"daily",run(){return 2}})',
  };
  host.releases.failPublication = true;
  await update("b");
  await expect(status).toHaveText("Publication failed", { timeout: 25000 });
  await reopen(1);
  await expect(status).toHaveText("Publication failed");
  await expect(current).toHaveText("Current version 1 · aaaaaaaa");
  await expect(consumer).toBeChecked();
  await expect(
    dialog.getByRole("region", { name: "Registered tasks" }),
  ).toContainText("tasks/daily.ts");
  expect(host.releases.digest).toBe(firstImage);
  const scheduled = await taskRelease({ action: "pin", input: occurrence });
  expect(scheduled?.releaseId).toBe(first?.releaseId);
  await test.step("the owner can revoke access while a newer commit is broken", async () => {
    await expect(consumer).toBeEnabled();
    await consumer.click();
    await expect(consumer).not.toBeChecked();
    await expect(consumer).toBeDisabled();
    await reopen(1);
    await expect(consumer).not.toBeChecked();
    await expect(consumer).toBeDisabled();
    const { registration } = await releaseStatus();
    expect(registration.target.registrationId).toBe(first!.releaseId);
    const change = (data: object) =>
      page.request.post(origin + "/api/trpc/project.changeTaskSettings", {
        headers: { Origin: origin },
        data: { json: { ...registration.target, ...data } },
      });
    expect(
      (await change({ consumerId: backend, enabled: true })).status(),
    ).toBe(409);
    expect(
      (
        await change({
          taskId: "daily",
          catalogVersion: "2026-11-07.3",
          profileId: "free-256",
          storageBytes: 256000000,
        })
      ).status(),
    ).toBe(409);
    await expect(
      taskRelease({
        action: "pin",
        input: { ...submission, runId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("scope");
    expect(await taskRelease({ action: "read", input: submission })).toEqual(
      first,
    );
  });
  await expect(publish).toBeDisabled();
  await refresh();
  host.releases.failPublication = false;
  await dialog.getByLabel("Force apply").check();
  await publish.click();
  await expect(current).toHaveText("Current version 2 · bbbbbbbb", {
    timeout: 25000,
  });
  const secondImage = host.releases.digest;
  expect(secondImage).not.toBe(firstImage);
  await reopen(2);
  await expect(consumer).not.toBeChecked();
  await consumer.click();
  await expect(consumer).toBeChecked();
  await expect(consumer).toBeEnabled();
  await dialog.getByText("Release history", { exact: true }).click();
  await expect(rows).toHaveText([
    /Version 2.*bbbbbbbb/,
    /Publication failed.*bbbbbbbb/,
    /Version 1.*aaaaaaaa/,
  ]);
  await rows
    .first()
    .getByText(/Version 2/)
    .click();
  await expect(rows.first()).toContainText(secondImage);
  await expect(rows.first()).toContainText("tasks/new.js#next");
  await expect(rows.first()).not.toContainText(firstRelease);
  await expect(rows.first()).not.toContainText(firstArchive);
  await rows
    .last()
    .getByText(/Version 1/)
    .click();
  await expect(rows.last()).toContainText(firstRelease);
  await expect(rows.last()).toContainText(firstArchive);
  await expect(rows.last()).toContainText(firstImage);
  await expect(rows.last()).toContainText("tasks/daily.ts#send");
  for (const input of [submission, occurrence]) {
    const previous = await taskRelease({ action: "read", input });
    expect(previous).toMatchObject({
      releaseId: first!.releaseId,
      image: firstImage,
      task: first!.task,
    });
    expect(await taskRelease({ action: "pin", input })).toEqual(previous);
    const next = await taskRelease({
      action: "pin",
      input: { ...input, runId: crypto.randomUUID() },
    });
    expect(next).toMatchObject({
      version: 2,
      image: secondImage,
      commit: "b".repeat(40),
      task: { id: "daily", module: "tasks/new.js", exportName: "next" },
    });
    expect(next?.releaseId).not.toBe(first!.releaseId);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await test.step("revocation prevents consumer replays and leaves the owner's pin intact", async () => {
    await consumer.click();
    await expect(consumer).not.toBeChecked();
    await expect(consumer).toBeEnabled();
    await expect(
      taskRelease({ action: "pin", input: submission }),
    ).rejects.toThrow("scope");
    await expect(
      taskRelease({
        action: "pin",
        input: { ...submission, runId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("scope");
    expect(await taskRelease({ action: "read", input: submission })).toEqual(
      first,
    );
    await consumer.click();
    await expect(consumer).toBeChecked();
    await expect(consumer).toBeEnabled();
    await expect(
      taskRelease({
        action: "pin",
        input: { ...submission, taskId: "invoice" },
      }),
    ).rejects.toThrow("conflict");
    await expect(
      taskRelease({
        action: "read",
        input: { ...submission, ownerId: "user_other" },
      }),
    ).rejects.toThrow("scope");
    await expect(
      taskRelease({
        action: "read",
        input: { ...submission, environmentId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("scope");
  });
  await test.step("the store rejects in-place changes to a published implementation or run pin", async () => {
    await expect(
      db.query(
        `UPDATE "JobReleases" SET implementation = jsonb_set(implementation, '{image}', to_jsonb($2::text))
       WHERE "releaseId"=$1`,
        [first!.releaseId, secondImage],
      ),
    ).rejects.toThrow("Job releases and task pins are immutable");
    await expect(
      db.query(
        `UPDATE "TaskReleasePins" SET "taskId"='invoice' WHERE "runId"=$1`,
        [submission.runId],
      ),
    ).rejects.toThrow("Job releases and task pins are immutable");
    expect(await taskRelease({ action: "read", input: submission })).toEqual(
      first,
    );
  });
  await test.step("a downgrade or exhausted grant blocks new pins without changing previous selections", async () => {
    await db.exec(
      `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
    );
    const hardware = dialog.getByLabel("Hardware for daily");
    await hardware.selectOption({
      label: "0.5 vCPU · 512 MB · 0.5 CU · 256 MB scratch",
    });
    await expect(hardware.locator("option:checked")).toContainText("512 MB");
    await expect(hardware).toBeEnabled();
    const larger = { ...submission, runId: crypto.randomUUID() };
    const selected = await taskRelease({ action: "pin", input: larger });
    expect(selected?.task.hardware.profileId).toBe("small-512");
    await db.exec(
      `UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"='user_capacity'`,
    );
    await expect(dialog).toContainText("Saved size unavailable");
    await expect(
      taskRelease({
        action: "pin",
        input: { ...occurrence, runId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("size");
    await hardware.selectOption({
      label: "0.5 vCPU · 256 MB · 0.5 CU · 256 MB scratch",
    });
    await expect(dialog).not.toContainText("Saved size unavailable");
    await db.exec(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"='user_capacity'`,
    );
    const waiting = { ...submission, runId: crypto.randomUUID() };
    await expect(
      taskRelease({ action: "pin", input: waiting }),
    ).rejects.toThrow("allowance");
    expect(await taskRelease({ action: "read", input: waiting })).toBeNull();
    expect(await taskRelease({ action: "read", input: larger })).toEqual(
      selected,
    );
    await db.exec(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"='user_capacity'`,
    );
  });

  await test.step("a late build cannot take over and the newest push cannot resume a held version", async () => {
    await refresh();
    const pending = { ...occurrence, runId: crypto.randomUUID() };
    const [one, two] = await Promise.all([
      taskRelease({ action: "pin", input: pending }),
      taskRelease({ action: "pin", input: pending }),
    ]);
    expect(one).toEqual(two);
    expect(one?.version).toBe(2);
    await rows
      .first()
      .getByRole("button", { name: "Flag external API change" })
      .click();
    await expect(dialog).toContainText("1 job release on hold");
    await expect(
      taskRelease({
        action: "pin",
        input: { ...submission, runId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("held");
    host.releases.holdBuild = true;
    await update("c");
    await expect(status).toHaveText("Building", { timeout: 25000 });
    host.releases.files = {};
    await update("d");
    await expect(dialog).toContainText("Queued dddddddd");
    await expect(current).toHaveText("Current version 2 · bbbbbbbb");
    host.releases.holdBuild = false;
    await expect(current).toHaveText("Current version 3 · dddddddd", {
      timeout: 35000,
    });
    await reopen(3);
    await expect(dialog).toContainText("1 job release on hold");
    await dialog.getByText("Release history", { exact: true }).click();
    await expect(rows.first()).toContainText("Version 3 · dddddddd");
    await expect(rows.nth(1)).toContainText("Superseded · cccccccc");
    await expect(rows.nth(2)).toContainText("Version 2 · bbbbbbbb · On hold");
    expect(await taskRelease({ action: "read", input: pending })).toEqual({
      ...one,
      held: true,
    });
    await expect(
      taskRelease({
        action: "pin",
        input: { ...occurrence, runId: crypto.randomUUID() },
      }),
    ).rejects.toThrow("task");
    for (const input of [submission, occurrence]) {
      const latest = await taskRelease({
        action: "pin",
        input: { ...input, runId: crypto.randomUUID(), taskId: "invoice" },
      });
      expect(latest).toMatchObject({
        version: 3,
        commit: "d".repeat(40),
        image: host.releases.digest,
      });
    }
    const stale = await page.request.post(
      origin + "/api/trpc/project.requestRelease",
      {
        headers: { Origin: origin },
        data: {
          json: {
            ...scope,
            selection: review.selection,
            decision: "force",
            review: review.proposal.review,
            buildOnly: true,
          },
        },
      },
    );
    expect(stale.status()).toBe(409);
  });

  await test.step("changed authority between publication and cleanup never promotes a new version", async () => {
    await refresh();
    host.releases.holdBuild = true;
    await update("e");
    await expect(status).toHaveText("Building", { timeout: 25000 });
    await db.exec(
      `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_capacity'`,
    );
    host.releases.holdBuild = false;
    await expect(status).toHaveText("Release not applied", { timeout: 25000 });
    await reopen(3);
    await expect(current).toHaveText("Current version 3 · dddddddd");
    await dialog.getByText("Push history").click();
    await expect(dialog.getByRole("listitem").first()).toContainText(
      "Release not applied",
    );
    await expect(dialog.getByRole("listitem").last()).toContainText(
      "Publication failed",
    );
    await db.exec(`UPDATE "Projects" SET "userId"='user_other' WHERE id=501`);
    await expect(dialog).toContainText("Release status unavailable");
    const historyResult = await page.request.get(
      origin + "/api/trpc/project.jobHistory",
      {
        params: {
          input: JSON.stringify({ json: { serviceId, projectId: 501 } }),
        },
      },
    );
    expect(historyResult.status()).toBe(404);
    await expect(
      taskRelease({ action: "read", input: submission }),
    ).rejects.toThrow("scope");
  });
  expect(host.workload.vms.size).toBe(0);
});
