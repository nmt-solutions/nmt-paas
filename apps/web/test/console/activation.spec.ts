import { expect } from "@playwright/test";
import { test } from "./fixture";

test.use({ integrations: "pending" });

test("visitors can inspect an example deployment without an account", async ({
  page,
  consoleApp: { origin, db },
}) => {
  test.setTimeout(120_000);
  await page.goto(origin);
  const preview = page.getByRole("region", { name: "Example deployment" });
  await expect(preview).toBeVisible();
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    "/assets/nmt-logo.svg",
  );
  const icon = await page.request.get(`${origin}/favicon.ico`);
  expect(icon.headers()["content-type"]).toContain("image/svg+xml");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: test.info().outputPath("home.png"),
    fullPage: true,
  });
  await preview.getByRole("tab", { name: "Build logs" }).click();
  await expect(
    preview.getByText("Build completed", { exact: false }),
  ).toBeVisible();
  await preview.getByRole("tab", { name: "Runtime" }).click();
  await expect(
    preview.getByText("Listening on port 3000", { exact: false }),
  ).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await preview.getByRole("tab", { name: "Overview" }).click();
  await expect(preview.getByText("Container started")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.screenshot({
    path: test.info().outputPath("home-mobile.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("menu")).toBeHidden();
  await page.screenshot({
    path: test.info().outputPath("home-dark.png"),
    fullPage: true,
  });
  expect((await db.query('SELECT * FROM "Deployments"')).rows).toHaveLength(3);
});

test("sign-in and protected routes stay unavailable with credentials until hosted identity is verified", async ({
  page,
  consoleApp: { origin, db },
}) => {
  test.setTimeout(120_000);
  await page.goto(origin);
  await expect(
    page.getByText("Sign-in unavailable", { exact: true }),
  ).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Log in" })).toHaveCount(0);
  for (const path of [
    "/api/auth/login",
    "/api/auth/callback",
    "/account",
    "/projects/new",
    "/admin",
    "/api/trpc/account.plan",
  ]) {
    const response = await page.request.get(origin + path, { maxRedirects: 0 });
    expect(response.status()).toBe(503);
  }

  for (const path of [
    "/api/trpc/project.create",
    "/api/trpc/project.requestStart",
    "/api/trpc/project.requestRelease",
    "/api/jobs/trigger",
    "/api/payments/checkout",
  ]) {
    const response = await page.request.post(origin + path, {
      headers: { Origin: origin },
      data: {},
      maxRedirects: 0,
    });
    expect(response.status()).toBe(503);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.text()).toBe("Sign-in is unavailable.");
  }
  expect((await db.query('SELECT * FROM "UserAccounts"')).rows).toEqual([]);
});
