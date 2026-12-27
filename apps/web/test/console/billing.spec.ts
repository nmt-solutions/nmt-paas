import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({
  integrations: "quotes",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test.afterEach(async ({ consoleApp: { db } }) => {
  await db.exec(
    "RESET search_path; DROP FUNCTION IF EXISTS public.clock_timestamp()",
  );
});

test("Account keeps balances visible through a billing outage and a lost quote reply", async ({
  page,
  consoleApp: { host, origin },
}) => {
  host.identity.id = "user_billing_recovery";
  await openConsole(page, origin);
  // The account queries may share one tRPC batch. Fail just billing and
  // preserve the real balances and notices returned alongside it.
  const billingRead = (url: URL) =>
    url.pathname.startsWith("/api/trpc/") &&
    url.pathname.split("/").at(-1)!.split(",").includes("account.billing");
  await page.route(billingRead, async (route) => {
    const url = new URL(route.request().url());
    const index = url.pathname
      .split("/")
      .at(-1)!
      .split(",")
      .indexOf("account.billing");
    const response = await route.fetch();
    const replies = await response.json();
    replies[index] = {
      error: {
        json: {
          message: "Billing unavailable",
          code: -32603,
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 503 },
        },
      },
    };
    await route.fulfill({ response, json: replies });
  });
  await page.goto(origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  const alert = page
    .getByRole("region", { name: "Free plan" })
    .getByRole("alert");
  await expect(alert).toContainText("Quotes are unavailable");
  await page.unroute(billingRead);
  await page
    .getByRole("button", { name: "Try again" })
    .click({ timeout: 5000 });
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await page.route(
    "**/api/trpc/account.createQuote?*",
    async (route) => {
      const saved = await route.fetch();
      expect(saved.ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Review quote" }).click();
  await expect(alert).toHaveText("Check the latest quote before trying again.");
  await expect(
    page.getByRole("region", { name: "100 CU-hour quote" }),
  ).toContainText("₹150.00 once");
  await page.reload();
  await expect(page.getByText(/Quote · ₹150.00/)).toBeVisible();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
});

test("a leap February quote rounds a half paise up and preserves the account after reload", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_plan_quote";
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-15T12:00:00Z'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "Starter plan" });
  await page.getByRole("button", { name: "Review quote" }).click();
  const quote = page.getByRole("region", { name: "Starter quote" });
  await expect(quote).toContainText("₹500.01 now");
  await expect(quote).toContainText("900 additional CU-hours");
  await expect(quote).toContainText("Separate consent");
  await expect(quote).toContainText("₹1,000.01 per month from 1 March 2028");
  await expect(quote).toContainText("Expires 15 February 2028 at 12:15:00 UTC");
  await expect(page.getByRole("button", { name: "Checkout" })).toBeDisabled();
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-15T12:14:59Z'::timestamptz $$;
  `);
  await page.reload();
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  await billing.click();
  await expect(quote).toContainText("₹500.01 now");
  await expect(quote).toContainText("Expires 15 February 2028 at 12:15:00 UTC");
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-15T12:15:00Z'::timestamptz $$;
  `);
  await expect(page.getByText(/Quote expired/)).toBeVisible({ timeout: 10000 });
  await expect(quote).not.toBeVisible();
  await page.getByRole("button", { name: "Review quote" }).click();
  await expect(quote).toContainText("₹499.65 now");
  await expect(quote).toContainText("Expires 15 February 2028 at 12:30:00 UTC");
});

test("a one-time extension explains the usable maximum and expires at the UTC boundary on mobile", async ({
  page,
  consoleApp: { db, host, origin },
}) => {
  host.identity.id = "user_extension_quote";
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-29T23:52:30Z'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_extension_quote'`);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  const choices = page.getByLabel("Quote for");
  await expect(choices.getByRole("option")).toHaveText([
    "Starter plan",
    "Pro plan",
    "100 CU-hours",
    "500 CU-hours",
    "2,000 CU-hours",
  ]);
  await choices.selectOption({ label: "500 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  const quote = page.getByRole("region", { name: "500 CU-hour quote" });
  await expect(quote).toContainText("₹600.00 once");
  await expect(quote).toContainText("No plan change or renewal");
  await expect(quote).toContainText("At most 0.5 CU-hours usable");
  await expect(quote).toContainText("No carry-forward");
  await expect(quote).toContainText("Expires 1 March 2028 at 00:00:00 UTC");
  await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Checkout" })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:00:00Z'::timestamptz $$;
  `);
  await page.reload();
  await page.getByText("Billing", { exact: true }).click();
  await expect(page.getByText(/Quote expired/)).toBeVisible();
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  await expect(page.getByText("Purchased compute")).toHaveCount(0);
});

test("a different session cannot replay, price or read the owner's quote", async ({
  page,
  consoleApp: { host, origin },
}) => {
  const endpoint = origin + "/api/trpc/account.";
  const post = (json: unknown) =>
    page.request.post(endpoint + "createQuote", {
      headers: { Origin: origin },
      data: { json },
    });
  expect((await page.request.get(endpoint + "billing")).status()).toBe(401);
  expect((await post({ offerKey: "a".repeat(64) })).status()).toBe(401);
  host.identity.id = "user_quote_first";
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  const choice = page.getByLabel("Quote for");
  await choice.selectOption({ label: "Pro plan" });
  const offerKey = await choice.inputValue();
  for (const override of [
    { ownerId: "user_quote_second" },
    { immediatePaise: 1 },
    { currency: "USD" },
    { expiresAt: "2099-01-01" },
    { cuHours: 3000 },
    { profileId: "large-8g" },
  ]) {
    expect((await post({ offerKey, ...override })).status()).toBe(400);
  }
  expect((await post({ offerKey: "0".repeat(64) })).status()).toBe(409);
  await page.getByRole("button", { name: "Review quote" }).click();
  await expect(page.getByRole("region", { name: "Pro quote" })).toBeVisible();
  const saved = (await (await page.request.get(endpoint + "billing")).json())
    .result.data.json;
  expect(saved.quote.purchase.consent).toBe("new");
  expect(saved.quote.purchase.computeProfiles).toContain("large-8g");
  expect(saved.quote.priceVersion).toBe("fixture-v1");
  await page.context().clearCookies();
  host.identity.id = "user_quote_second";
  await openConsole(page, origin);
  expect((await post({ offerKey })).status()).toBe(409);
  const denied = await page.request.get(endpoint + "billing", {
    params: { input: JSON.stringify({ json: { quoteId: saved.quote.id } }) },
  });
  expect(denied.status()).toBe(400);
  const empty = (await (await page.request.get(endpoint + "billing")).json())
    .result.data.json;
  expect(empty.quote).toBeNull();
  await page.goto(origin + "/account");
  await billing.click();
  await expect(choice).toBeVisible();
  await expect(page.getByRole("region", { name: "Pro quote" })).toHaveCount(0);
});

test("a changed plan withdraws the old review and explains replacement consent", async ({
  page,
  consoleApp: { host, db, origin },
}) => {
  host.identity.id = "user_upgrade_quote";
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-01-30T23:59:59Z'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  const selection = page.getByLabel("Quote for");
  const review = page.getByRole("button", { name: "Review quote" });
  await selection.selectOption({ label: "Starter plan" });
  await review.click();
  const starter = page.getByRole("region", { name: "Starter quote" });
  await expect(starter).toBeVisible();
  await selection.selectOption({ label: "Pro plan" });
  await expect(starter).toHaveCount(0);
  await db.exec(`
    BEGIN;
    UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"='user_upgrade_quote';
    UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"=3960000000000,
      "usedMilliCuMs"=180000000000 WHERE "ownerId"='user_upgrade_quote';
    COMMIT;
  `);
  await review.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Offers changed" }),
  ).toBeVisible();
  await page.reload();
  await billing.click();
  await expect(page.getByText(/Terms changed/)).toBeVisible();
  await expect(
    selection.getByRole("option", { name: "Starter plan" }),
  ).toHaveCount(0);
  await selection.selectOption({ label: "Pro plan" });
  await review.click();
  const quote = page.getByRole("region", { name: "Pro quote" });
  await expect(quote).toContainText("₹96.78 now");
  await expect(quote).toContainText("Separate consent for replacement renewal");
  await expect(quote).toContainText("₹4,000.02 per month");
  await quote.getByText("Calculation").click();
  await expect(quote).toContainText("86,401 of 2,678,400 seconds");
  await expect(quote).toContainText("696,782,258,064 milli-CU-milliseconds");
  await page.reload();
  await expect(page.getByText("50 of 1,100 CU-hours used")).toBeVisible();
});
