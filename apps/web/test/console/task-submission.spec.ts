import { expect } from "@playwright/test";
import { tasks } from "@nmt/jobs";
import { ownerTasks } from "@nmt/jobs/owner";
import { env } from "node:process";
import { openConsole, ownerConnection, test } from "./fixture";
import { seed } from "./capacity-fixture";
import { pushClient } from "./push-client";
import { localJobs } from "./local-jobs";

test.use({
  integrations: "taskSubmission",
  trace: "off",
  video: "off",
  screenshot: "off",
});
test.setTimeout(180_000);

test("an owner submits a task and can find the queued run after reload", async ({
  page,
  browser,
  request,
  consoleApp,
}) => {
  const { db, host, origin } = consoleApp;
  await seed(db, host, 8000);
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
  host.releases.files = {
    "tasks/greet.ts":
      'import {task} from "@nmt/jobs"; export const greet = task({id:"greet",run({name}){return name}})',
  };

  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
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

  const runs = dialog.getByRole("list", { name: "Recent runs" });
  const submit = button("Submit run");
  await button("Run greet").click({ timeout: 5000 });
  await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
  const key = dialog.getByLabel("Key for this run");
  const retryKey = dialog.getByText("Retry key", { exact: true });
  await expect(retryKey).toBeVisible();
  await expect(key).toBeHidden();
  await retryKey.click();
  const original = await key.inputValue();
  await retryKey.click();
  let accepted = "";
  await page.route(
    "**/api/jobs/runs",
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(202);
      accepted = (await response.json()).id;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await submit.click();
  await expect(dialog).toContainText("Submit again to check this run.");
  await expect(key).toBeHidden();
  await expect(runs).toContainText("greet · Queued · Version 1");
  const runId = await runs.locator("code").innerText();
  expect(runId).toMatch(/^[a-f0-9-]{36}$/);
  expect(runId).toBe(accepted);
  const head = "b".repeat(40);
  await consoleApp.setBranchHead(head);
  expect((await pushClient(request, consoleApp)(head)).status()).toBe(202);
  await expect(dialog.getByText(/^Current version 2/)).toBeVisible({
    timeout: 25000,
  });
  await retryKey.click();
  await expect(key).toHaveValue(original);
  await submit.click();
  await expect(dialog).toContainText("Accepted run " + runId);
  await expect(submit).toBeHidden();
  await button("New run").click();
  await expect(key).not.toHaveValue(original);
  await expect(dialog.getByLabel("JSON input")).toHaveValue('{"name":"Asha"}');
  await expect(runs.getByRole("listitem")).toHaveCount(1);
  await key.fill(original);
  await dialog.getByLabel("JSON input").fill('{"name":"Bella"}');
  await submit.click();
  await expect(dialog).toContainText(
    "This key was used for a different request.",
  );
  await expect(runs.getByRole("listitem")).toHaveCount(1);
  await test.step("exhaustion refuses new work without consuming the key", async () => {
    await db.exec(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"='user_capacity'`,
    );
    await key.fill("next-greeting");
    const refusal = page.waitForResponse("**/api/jobs/runs");
    await submit.click();
    const response = await refusal;
    expect(response.status()).toBe(429);
    const now = new Date();
    const reset = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    );
    expect(await response.json()).toEqual({
      message: expect.stringMatching(/Usage quota exhausted.*upgrade/i),
      resetsAt: reset.toISOString(),
      account: "/account",
    });
    await expect(dialog).toContainText("Usage quota exhausted");
    await expect(dialog).toContainText(
      reset.toISOString().slice(0, 10) + " at 00:00 UTC",
    );
    await expect(runs.getByRole("listitem")).toHaveCount(1);
    await key.fill(original);
    await dialog.getByLabel("JSON input").fill('{"name":"Asha"}');
    await submit.click();
    await expect(dialog).toContainText("Accepted run " + runId);
    await button("New run").click();
    await db.exec(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"='user_capacity'`,
    );
    await key.fill("next-greeting");
    await submit.click();
    await expect(runs).toContainText("greet · Queued · Version 2");
    await expect(runs.getByRole("listitem")).toHaveCount(2);
  });
  await page.reload();
  await button("Release Reports").click();
  await expect(runs).toContainText(runId);
  await expect(runs).toContainText("greet · Paused · Version 1");
  await expect(runs).toContainText("Compatibility review needed");
  const owner = ownerTasks(await ownerConnection(page, origin));
  expect(await owner.status(runId)).toMatchObject({
    id: runId,
    version: 1,
    state: "queued",
    retryHold: "compatibility",
    heldByVersion: 2,
    canCancel: true,
  });
  await test.step("Account includes the paused run in the shared task queue", async () => {
    const account = await page.context().newPage();
    try {
      await account.goto(origin + "/account");
      const queue = account.getByRole("region", { name: "Task queue" });
      await expect(queue).toContainText("2 of 100 slots");
      await expect(queue).toContainText("30 bytes of 32 MB");
      await expect(account.locator("body")).not.toContainText("Asha");
    } finally {
      await account.close();
    }
  });
  await test.step("a foreign definition and forged callers cannot submit", async () => {
    const foreign = crypto.randomUUID();
    await db.query(
      `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
      VALUES ($1,2,'Private task','job','user_other')`,
      [foreign],
    );
    await page.setViewportSize({ width: 375, height: 812 });
    await button("Run greet").click();
    const endpoint = origin + "/api/jobs/runs";
    let input: Record<string, unknown> = {};
    await page.route(
      endpoint,
      async (route) => {
        input = route.request().postDataJSON();
        await route.continue({
          postData: JSON.stringify({ ...input, serviceId: foreign }),
        });
      },
      { times: 1 },
    );
    await submit.click();
    await expect(dialog).toContainText("Task unavailable");
    await expect(runs.getByRole("listitem")).toHaveCount(2);
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    const post = (change: object) =>
      page.request.post(endpoint, {
        headers: { Origin: origin },
        data: { ...input, ...change },
      });
    expect((await post({ payload: "é".repeat(128_000) })).status()).toBe(413);
    expect((await post({ payload: "a".repeat(4_002_000) })).status()).toBe(413);
    for (const change of [
      { ownerId: "user_other" },
      { consumerId: backend },
      { origin: { kind: "schedule", scheduleId: crypto.randomUUID() } },
      { parentRunId: runId },
    ]) {
      expect((await post(change)).status()).toBe(400);
    }
    for (const change of [
      { projectId: 2 },
      { environmentId: crypto.randomUUID() },
      { taskId: "unknown" },
      { serviceId: backend },
    ]) {
      expect((await post(change)).status()).toBe(404);
    }
    expect(
      (
        await request.post(endpoint, {
          headers: { Origin: origin },
          data: input,
        })
      ).status(),
    ).toBe(401);
  });
  await test.step("only an authorized backend may trigger or replay with its credential", async () => {
    const consumer = dialog.getByRole("checkbox", {
      name: "Store API",
      exact: true,
    });
    await consumer.click();
    await expect(consumer).toBeChecked();
    await expect(consumer).toBeEnabled();
    const issued = page.waitForResponse(origin + "/api/jobs/credentials");
    await button("Issue key for Store API").click({ timeout: 5000 });
    const response = await issued;
    expect(response.status()).toBe(201);
    await expect(button("Copy key")).toBeVisible();
    await button("Done").click();
    await expect(dialog).toContainText("Key expires");
    env.NMT_JOBS_URL = origin;
    env.NMT_JOBS_TOKEN = (await response.json()).token;
    try {
      const trigger = () =>
        tasks.trigger(
          "greet",
          { name: "Asha" },
          { idempotencyKey: "backend-test" },
        );
      const first = await trigger();
      expect((await trigger()).id).toBe(first.id);
      await expect(runs).toContainText(first.id);
      // Even for its own submission a backend cannot read owner status or
      // cancel the run. Send an exact Origin to reach the session check.
      const endpoint = origin + "/api/jobs/runs";
      const headers = {
        Authorization: "Bearer " + env.NMT_JOBS_TOKEN,
        Origin: origin,
        Accept: "application/json",
      };
      const denied = await fetch(endpoint + "/" + first.id, {
        headers,
        redirect: "error",
      });
      expect(denied.status).toBe(401);
      const cancel = await fetch(endpoint, {
        method: "DELETE",
        redirect: "error",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ runId: first.id }),
      });
      expect(cancel.status).toBe(401);
      expect(await owner.status(first.id)).toMatchObject({
        version: 2,
        status: "queued",
        canCancel: true,
      });
      await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
        WHERE "ownerId"='user_capacity'`);
      expect((await trigger()).id).toBe(first.id);
      await expect(
        tasks.trigger(
          "greet",
          { name: "Bella" },
          { idempotencyKey: "backend-rejected" },
        ),
      ).rejects.toMatchObject({
        status: 429,
        message: expect.stringMatching(
          /Usage quota exhausted.*00:00 UTC.*upgrade/i,
        ),
        resetsAt: expect.stringMatching(/-01T00:00:00.000Z$/),
        account: "/account",
      });
      await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0
        WHERE "ownerId"='user_capacity'`);
      await test.step("the two Jobs environments reject each other's active keys", async () => {
        const cleanup = new AsyncDisposableStack();
        try {
          const local = await browser.newPage();
          cleanup.defer(() => local.close());
          const { origin: development, authorization } = await localJobs(
            local,
            cleanup,
          );
          const submit = async (
            url: string,
            headers: Record<string, string>,
            input: object,
          ) => {
            const reply = await fetch(url, {
              method: "POST",
              headers: { ...headers, "Content-Type": "application/json" },
              redirect: "error",
              body: JSON.stringify(input),
            });
            return reply.status;
          };
          const input = { taskId: "hello", payload: { name: "Asha" } };
          expect(
            await submit(
              development + "/run",
              {
                Origin: development,
                Authorization: "Bearer " + env.NMT_JOBS_TOKEN,
              },
              input,
            ),
          ).toBe(401);
          expect(
            await submit(
              origin + "/api/jobs/trigger",
              { Authorization: authorization },
              {
                taskId: "greet",
                payload: { name: "Asha" },
                idempotencyKey: "local-denied",
              },
            ),
          ).toBe(401);
          expect(
            await submit(
              development + "/run",
              {
                Origin: origin,
                Authorization: authorization,
              },
              input,
            ),
          ).toBe(403);
          await local.reload();
          await expect(
            local.getByRole("button", { name: "Run locally" }),
          ).toBeEnabled();
          await expect(
            local.getByRole("region", { name: "Latest local run" }),
          ).toBeHidden();
        } finally {
          await cleanup.disposeAsync();
        }
      });
      await expect(
        tasks.trigger("greet", { name: "Asha" }, { idempotencyKey: original }),
      ).rejects.toMatchObject({ status: 409 });
      await consumer.click();
      await expect(consumer).not.toBeChecked();
      await expect(consumer).toBeEnabled();
      await expect(trigger()).rejects.toMatchObject({ status: 401 });
      await consumer.click();
      await expect(consumer).toBeChecked();
      await expect(consumer).toBeEnabled();
      await expect(trigger()).rejects.toMatchObject({ status: 401 });
    } finally {
      delete env.NMT_JOBS_TOKEN;
      delete env.NMT_JOBS_URL;
    }
  });
  await test.step("invalid numeric input is not silently submitted as null", async () => {
    await dialog.getByLabel("JSON input").fill('{"total":1e999}');
    await submit.click();
    await expect(dialog).toContainText("Enter valid JSON.");
    await expect(runs.getByRole("listitem")).toHaveCount(3);
  });
  expect(host.workload.vms.size).toBe(0);
});
