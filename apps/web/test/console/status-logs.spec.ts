import { expect } from "@playwright/test";
import { signIn, test } from "./fixture";

test.setTimeout(120_000);

test("an owner can inspect the latest owned deployment and page through its persisted output", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  await expect(page.getByRole("heading", { name: "catalog" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Commit abcde123")).toBeVisible();
  await expect(
    page.getByText("Container started", { exact: true }).first(),
  ).toBeVisible();
  const history = page.getByRole("region", { name: "Deployment logs" });
  await expect(history).toContainText("Build step 101");
  await expect(history).not.toContainText(/Build step 1\b/);
  await page.getByRole("button", { name: "Older logs" }).click();
  await expect(history).toContainText(/Build step 1\b/);
  await expect(history).not.toContainText("Build step 101");
  await page.reload();
  await expect(page.getByText("Commit abcde123")).toBeVisible();
  await expect(history).toContainText("Build step 101");
  await expect(page.getByText("Listening on port 8080")).toBeVisible();
});

test("foreign app and deployment links do not disclose output or silently show another deployment", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  await page.goto(`${consoleApp.origin}/projects/1/apps/1?deployment=21`);
  await expect(
    page.getByRole("heading", { name: "Deployment unavailable" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    /Private output|Build step/,
  );

  await page.goto(`${consoleApp.origin}/projects/2/apps/2`);
  await expect(
    page.getByRole("heading", { name: "Application unavailable" }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    /Private service|Private output/,
  );
  const denied = await page.request.get(
    `${consoleApp.origin}/api/apps/2/runtime-logs`,
  );
  expect(denied.status()).toBe(404);
  await expect.poll(() => consoleApp.host.subscriptions.size).toBe(0);
});

test("a provider error leaves the saved status intact and permits a clean reconnect", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  const runtime = page.getByRole("region", { name: "Application logs" });
  await expect(runtime).toContainText("Listening on port 8080", {
    timeout: 30_000,
  });
  for (const stream of consoleApp.host.subscriptions) {
    stream.write(
      'event: error\ndata: {"message":"provider-only diagnostic"}\n\n',
    );
    stream.write('event: end\ndata: {"reason":"error"}\n\n');
  }
  await expect(runtime.getByRole("alert")).toHaveText(
    "Failed to read runtime logs.",
  );
  await expect(page.locator("body")).not.toContainText(
    "provider-only diagnostic",
  );
  await expect.poll(() => consoleApp.host.subscriptions.size).toBe(0);
  await expect(page.getByText("Commit abcde123")).toBeVisible();
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(runtime.getByRole("alert")).toHaveCount(0);
  await expect(runtime).toContainText(/Live.*deployment #11/);
  await expect(runtime).toContainText("Listening on port 8080");
  await page.getByRole("link", { name: "All projects" }).click();
  await expect.poll(() => consoleApp.host.subscriptions.size).toBe(0);
});

test("a runtime failure releases the subscription even if the host never sends its final frame", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  const runtime = page.getByRole("region", { name: "Application logs" });
  await expect(runtime).toContainText("Listening on port 8080", {
    timeout: 30_000,
  });
  for (const stream of consoleApp.host.subscriptions) {
    stream.write('event: error\ndata: {"message":"private failure"}\n\n');
  }
  await expect(runtime.getByRole("alert")).toHaveText(
    "Failed to read runtime logs.",
  );
  await expect.poll(() => consoleApp.host.subscriptions.size).toBe(0);
  await expect(page.locator("body")).not.toContainText("private failure");
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(runtime).toContainText(/Live.*deployment #11/);
  await expect(runtime).toContainText("Listening on port 8080");
  await page.reload();
  await expect(page.getByText("Commit abcde123")).toBeVisible();
});

test("revoking project access closes a live subscription even when the browser stops polling", async ({
  page,
  consoleApp,
}) => {
  await page.clock.install();
  await signIn(page, consoleApp.origin);
  await expect(page.getByText("Listening on port 8080")).toBeVisible({
    timeout: 30_000,
  });
  await expect.poll(() => consoleApp.host.subscriptions.size).toBe(1);
  const pauseAt = await page.evaluate(() => Date.now() + 500);
  await page.clock.pauseAt(pauseAt);
  await consoleApp.db.exec(
    `UPDATE "Projects" SET "userId" = 'user_other' WHERE id = 1`,
  );
  try {
    await expect
      .poll(() => consoleApp.host.subscriptions.size, { timeout: 7_000 })
      .toBe(0);
    await page.clock.fastForward(2_500);
    await page.clock.resume();
    await expect(
      page.getByRole("heading", { name: "Application unavailable" }),
    ).toBeVisible();
    await expect(page.locator("body")).not.toContainText(
      /Build step|Listening on port|abcde123/,
    );
    const denied = await page.request.get(
      `${consoleApp.origin}/api/apps/1/runtime-logs`,
    );
    expect(denied.status()).toBe(404);
  } finally {
    await consoleApp.db.exec(
      `UPDATE "Projects" SET "userId" = 'user_owner' WHERE id = 1`,
    );
  }
});

test("bounded live output and history controls remain readable on a phone", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  const runtime = page.getByRole("region", { name: "Application logs" });
  await expect(runtime).toContainText("Listening on port 8080", {
    timeout: 30_000,
  });
  const lines = [
    "Discarded line",
    ...Array(999).fill("Running"),
    "Newest line",
  ];
  const frames = lines.map((line) => `data: ${JSON.stringify(line)}\n\n`);
  for (const stream of consoleApp.host.subscriptions) {
    stream.write(frames.join(""));
  }
  await expect(runtime).toContainText("Earlier output truncated");
  await expect(runtime).toContainText("Newest line");
  await expect(runtime).not.toContainText("Discarded line");
  await page.screenshot({
    path: test.info().outputPath("desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({
    path: test.info().outputPath("phone.png"),
    fullPage: true,
  });
  const history = page.getByRole("region", { name: "Deployment logs" });
  await history.scrollIntoViewIfNeeded();
  await expect(
    history.getByRole("button", { name: "View Deployment logs fullscreen" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    history.getByRole("button", { name: "Older logs" }),
  ).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});

test("build log expiry clears an open history without interrupting the running app", async ({
  page,
  consoleApp,
}) => {
  await signIn(page, consoleApp.origin);
  const history = page.getByRole("region", { name: "Deployment logs" });
  await expect(history).toContainText("Build step 101", { timeout: 30000 });
  await consoleApp.db.exec(
    `UPDATE "Deployments" SET "logNotice"='storage' WHERE id=11`,
  );
  await expect(history).toContainText("Output truncated. Storage full.");
  await page.getByRole("button", { name: "Older logs" }).click();
  await expect(history).toContainText(/Build step 1\b/);
  await consoleApp.db.exec(
    `UPDATE "Deployments" SET "logExpiresAt"=now() WHERE id=11`,
  );
  await expect(history).toContainText("Deployment logs expired.");
  await expect(history).not.toContainText("Build step");
  await page.reload();
  await expect(history).toContainText("Deployment logs expired.");
  await expect(page.getByText("Listening on port 8080")).toBeVisible();
});
