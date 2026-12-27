import { expect } from "@playwright/test";
import { runtimeId } from "./providers";
import { openConsole, signIn, test } from "./fixture";

test.setTimeout(120_000);

test("management, logs and retirement check current scope on every request", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  const read = (path: string, input: object) =>
    page.request.get(`${origin}/api/trpc/${path}`, {
      params: { input: JSON.stringify({ json: input }) },
    });
  const current = await read("app.getLatestSuccessDeployment", {
    projectId: 1,
    appId: 1,
  });
  expect((await current.json()).result.data.json.id).toBe(11);
  const mismatch = await read("app.getLatestSuccessDeployment", {
    projectId: 2,
    appId: 1,
  });
  expect((await mismatch.json()).result.data.json).toBeNull();
  for (const [path, input] of [
    ["app.get", { appId: 2 }],
    ["app.deploymentLogs", { projectId: 2, appId: 1, deploymentId: 11 }],
    ["app.deploymentLogs", { appId: 1, deploymentId: 12 }],
    ["app.deploymentLogs", { appId: 1, deploymentId: 21 }],
    ["app.deploymentLogs", { appId: 2, deploymentId: 21 }],
    ["deployment.publication", { deploymentId: 21 }],
    ["deployment.dispatches", { appId: 2 }],
    ["app.retirementStatus", { appId: 2 }],
    ["project.retirementStatus", { projectId: 2 }],
  ] as const) {
    const response = await read(path, input);
    expect(response.status(), path).toBe(404);
    expect(await response.text()).not.toMatch(
      /Private service|Private output|Private project/,
    );
  }
  for (const [path, input] of [
    ["app.delete", { appId: 2 }],
    ["project.deleteProject", { projectId: 2 }],
  ] as const) {
    const response = await page.request.post(`${origin}/api/trpc/${path}`, {
      headers: { Origin: origin },
      data: { json: input },
    });
    expect(response.status(), path).toBe(404);
  }
});

test("a stale app form cannot remove another owner's environment variable", async ({
  page,
  browser,
  consoleApp: { origin, host, db },
}) => {
  await db.exec(`INSERT INTO "EnvVars" ("projectId", key, "encryptedValue", env, "createdBy")
    VALUES (1, 'SHIPPING_REGION', 'unused', 'production', 'user_owner')`);
  const other = await browser.newPage();
  try {
    await page.clock.install();
    await signIn(page, origin);
    const remove = page.getByRole("button", { name: "Remove SHIPPING_REGION" });
    await expect(remove).toBeVisible({ timeout: 30_000 });
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));
    await db.exec(
      `UPDATE "EnvVars" SET "createdBy" = 'user_other' WHERE key = 'SHIPPING_REGION'`,
    );
    await remove.click();
    await page.clock.resume();
    await expect(page.getByText("Could not remove variable")).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Delete app" }),
    ).toBeVisible();
    await expect(remove).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Environment variables" }),
    ).toHaveCount(0);

    // Restore the variable to its owner's project and verify it through their UI.
    await db.exec(
      `UPDATE "EnvVars" SET "projectId" = 2 WHERE key = 'SHIPPING_REGION'`,
    );
    host.identity.id = "user_other";
    await openConsole(other, origin);
    await other.getByRole("link", { name: /Private service/ }).click();
    await expect(
      other.getByRole("heading", { name: "Private service" }),
    ).toBeVisible();
    await other.reload();
    const ownerRemove = other.getByRole("button", {
      name: "Remove SHIPPING_REGION",
    });
    await expect(ownerRemove).toBeVisible();
    await expect(
      other.getByText("Project values are not delivered to imported apps."),
    ).toBeVisible();
    await expect(other.getByText("Private output")).toBeVisible();
    await ownerRemove.click();
    await expect(other.getByText("Environment variable removed")).toBeVisible();
    await expect(
      other.getByRole("heading", { name: "Environment variables" }),
    ).toHaveCount(0);
    await other.reload();
    await expect(
      other.getByRole("button", { name: "Delete app" }),
    ).toBeVisible();
    await expect(ownerRemove).toHaveCount(0);
  } finally {
    host.identity.id = "user_owner";
    await other.close();
    await db.exec(`DELETE FROM "EnvVars" WHERE key = 'SHIPPING_REGION'`);
  }
});

test("returning from a denied app refreshes the project list after an account change", async ({
  page,
  consoleApp: { origin, host },
}) => {
  const nextTab = await page.context().newPage();
  try {
    await nextTab.goto(origin);
    await signIn(page, origin);
    await expect(page.getByText("Commit abcde123")).toBeVisible({
      timeout: 30_000,
    });
    host.identity.id = "user_other";
    await nextTab.getByRole("link", { name: "Log in" }).first().click();
    await expect(
      nextTab.getByRole("link", { name: "Open console" }),
    ).toBeVisible({ timeout: 15_000 });
    await page.bringToFront();
    await expect(
      page.getByRole("heading", { name: "Application unavailable" }),
    ).toBeVisible({ timeout: 10_000 });
    await page.getByRole("link", { name: "Back to projects" }).click();
    await expect(
      page.getByRole("heading", { name: "Private project" }),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText(
      /Studio|catalog|abcde123/,
    );
  } finally {
    host.identity.id = "user_owner";
    await nextTab.close();
  }
});

test("changing accounts in another tab clears the previous project's open actions", async ({
  page,
  consoleApp: { origin, host },
}) => {
  const nextTab = await page.context().newPage();
  try {
    await nextTab.goto(origin);
    await openConsole(page, origin);
    await page.getByRole("link", { name: "All projects" }).click();
    await page.getByRole("button", { name: "Manage Studio" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const prompt = page.getByRole("heading", { name: "Delete Studio?" });
    await expect(prompt).toBeVisible();

    host.identity.id = "user_other";
    await nextTab.getByRole("link", { name: "Log in" }).first().click();
    await expect(
      nextTab.getByRole("link", { name: "Open console" }),
    ).toBeVisible({ timeout: 15_000 });
    await page.bringToFront();
    await expect(prompt).toHaveCount(0, { timeout: 10_000 });
    await expect(
      page.getByRole("heading", { name: "Private project" }),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/Studio|catalog/);

    await nextTab.getByRole("link", { name: "Open console" }).click();
    await nextTab.getByRole("button", { name: /Console Owner/ }).click();
    await nextTab.getByRole("menuitem", { name: "Log out" }).click();
    await expect(
      page.getByText("Your session ended. Log in again."),
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator("body")).not.toContainText("Private project");
  } finally {
    host.identity.id = "user_owner";
    await nextTab.close();
  }
});

test("an app link must belong to the selected project", async ({
  page,
  consoleApp: { origin, host },
}) => {
  await signIn(page, origin);
  await expect(page.getByText("Listening on port 8080")).toBeVisible({
    timeout: 30_000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${origin}/projects/2/apps/1`);
  await expect(
    page.getByRole("heading", { name: "Application unavailable" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    /Private service|Build step|abcde123/,
  );
  await expect.poll(() => host.subscriptions.size).toBe(0);
  await page.getByRole("link", { name: "Back to projects" }).click();
  await expect(page.getByRole("heading", { name: "Studio" })).toBeVisible();
});

test("an open retirement report disappears when the app changes owners", async ({
  page,
  consoleApp: { origin, db },
}) => {
  await db.exec(`INSERT INTO "Apps"
    (id, "appName", "projectId", "gitProvider", "repoId", "createdBy", "resourceStatus", retirement)
    VALUES (9041, 'inventory', 1, 'github', 9041, 'user_owner', 'inactive',
      '{"status":"pending","message":"Inventory cleanup pending."}')`);
  try {
    await openConsole(page, origin);
    await page.goto(`${origin}/projects/1/apps/9041`);
    await expect(
      page.getByRole("heading", { name: "inventory retired" }),
    ).toBeVisible({ timeout: 30_000 });
    await db.exec(
      `UPDATE "Apps" SET "projectId" = 2, "createdBy" = 'user_other' WHERE id = 9041`,
    );
    await expect(
      page.getByRole("heading", { name: "Application unavailable" }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator("body")).not.toContainText(
      /inventory|Retry cleanup/i,
    );
  } finally {
    await db.exec(`DELETE FROM "Apps" WHERE id = 9041`);
  }
});

test("retirement retries incomplete cleanup after reload and preserves sibling runtimes", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  await db.exec(`
    INSERT INTO "Apps" (id, "appName", "projectId", "gitProvider", "repoId", "createdBy")
    VALUES (9042, 'shipping', 1, 'github', 9042, 'user_owner');
    INSERT INTO "Deployments" (id, "appId", "repoId", branch, commit, status, env, "userId", "createdBy")
    VALUES (9042, 9042, 9042, 'main', 'abcde123', 'success', 'production', 'user_owner', 'user_owner');
  `);
  const runtime = host.runtime;
  const id = runtime.seed(9042, 9042);
  runtime.failures.add(id);
  const running = async () =>
    (await runtime.docker.listContainers({ all: true }))
      .filter((item) => item.State === "running")
      .map((item) => item.Id);
  try {
    await openConsole(page, origin);
    await page.goto(`${origin}/projects/1/apps/9042`);
    const remove = page.getByRole("button", { name: "Delete app" });
    await remove.click();
    await remove.last().click();
    const retry = page.getByRole("button", { name: "Retry cleanup" });
    await expect(retry).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "shipping retired" }),
    ).toBeVisible();
    expect(await running()).toContain(id);
    runtime.failures.delete(id);
    await retry.click();
    const complete = page
      .getByText("Owned runtime cleanup complete.", { exact: true })
      .first();
    await expect(complete).toBeVisible();
    await page.reload();
    await expect(complete).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(
      runtime.docker.getContainer(id).inspect(),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await running()).toContain(runtimeId);
  } finally {
    runtime.failures.delete(id);
    await db.exec(
      `DELETE FROM "Deployments" WHERE id = 9042; DELETE FROM "Apps" WHERE id = 9042`,
    );
  }
});
