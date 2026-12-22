import { expect } from "@playwright/test";
import { test } from "./fixture";

test.use({ integrations: "pending" });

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
    "/api/trpc/account.plan",
  ]) {
    const response = await page.request.get(origin + path, { maxRedirects: 0 });
    expect(response.status()).toBe(503);
  }
  expect((await db.query('SELECT * FROM "UserAccounts"')).rows).toEqual([]);
});
