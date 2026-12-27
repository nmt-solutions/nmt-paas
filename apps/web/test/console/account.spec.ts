import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);

test.afterEach(({ consoleApp }) => {
  consoleApp.host.identity.id = "user_owner";
});

test("one Free management window covers console batches and owner HTTP requests and recovers after a minute", async ({
  page,
  consoleApp: { host, origin, db },
}) => {
  host.identity.id = "user_management";
  await openConsole(page, origin);
  await page.goto(origin);
  const at = async (instant: string) =>
    db.exec(`
      CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql VOLATILE AS $$ SELECT '${instant}'::timestamptz $$;
      SET search_path = public, pg_catalog;`);
  try {
    await at("2030-01-01T00:00:45Z");
    const read = () => page.request.get(origin + "/api/trpc/project.list");
    const invalid = () => page.request.get(origin + "/api/jobs/runs/missing");
    // Invalid input from a verified owner consumes a slot, too.
    for (let n = 0; n < 118; n++) {
      expect((await invalid()).status()).toBe(400);
    }
    const batch = await page.request.get(
      origin + "/api/trpc/project.list,project.list?batch=1",
    );
    expect(batch.status()).toBe(200);
    await at("2030-01-01T00:01:00Z");
    for (const request of [read, invalid]) {
      const response = await request();
      expect(response.status()).toBe(429);
      expect(response.headers()["retry-after"]).toBe("45");
    }
    await at("2030-01-01T00:01:45Z");
    expect((await read()).status()).toBe(200);
    await page.goto(origin + "/account");
    await expect(page.getByText("200 CU-hours available")).toBeVisible();
  } finally {
    await db.exec(
      "RESET search_path; DROP FUNCTION IF EXISTS public.clock_timestamp()",
    );
  }
});

test("a suspended owner can review recovery and see a new UTC allowance without reloading", async ({
  page,
  consoleApp: { host, origin, db },
}) => {
  host.identity.id = "user_reset_overview";
  await page.setViewportSize({ width: 320, height: 690 });
  await page.emulateMedia({ colorScheme: "dark" });
  try {
    await db.exec(`
      CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-29T23:59:58Z'::timestamptz $$;
      SET search_path = public, pg_catalog;
    `);
    await openConsole(page, origin);
    await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
      WHERE "ownerId"='user_reset_overview'`);
    await page.goto(origin + "/account");
    await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
    await expect(page.getByText(/Eligible services resume/)).toBeInViewport();
    await page.getByRole("button", { name: "Review options" }).click();
    await expect(page.getByRole("button", { name: "Checkout" })).toBeDisabled();
    await expect(page.getByText(/Upgrades are unavailable/)).toBeVisible();
    await expect(
      page.getByText(/Unlimited projects, apps and job services/),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320);
    await db.exec(`
      CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
        LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:00:00Z'::timestamptz $$;
    `);
    await expect(page.getByText("200 CU-hours available")).toBeVisible({
      timeout: 22000,
    });
    await expect(page.getByText(/Usage quota exhausted/)).toHaveCount(0);
    await expect(page.getByText(/Resets 1 April 2028/)).toBeVisible();
    await page.reload();
    await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  } finally {
    await db.exec(
      "RESET search_path; DROP FUNCTION IF EXISTS public.clock_timestamp()",
    );
  }
});

test("the workspace keeps the project action and account navigation accessible on a phone", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  const project = page.getByRole("link", { name: "New project", exact: true });
  await expect(project).toHaveCount(1);
  await expect(page.getByRole("link", { name: /catalog/ })).toBeVisible({
    timeout: 15_000,
  });
  await page.screenshot({ path: test.info().outputPath("dashboard.png") });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(project).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: test.info().outputPath("dashboard-mobile.png"),
  });
  const menu = page.getByRole("button", { name: "Toggle Sidebar" });
  await menu.click();
  const navigation = page.getByRole("navigation", { name: "Workspace" });
  await navigation.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(navigation).toBeHidden();
  await expect(page.getByRole("heading", { name: "Studio" })).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("projects-mobile.png"),
  });
  await menu.click();
  await navigation.getByRole("link", { name: "Account", exact: true }).click();
  await expect(navigation).toBeHidden();
  await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test("an incomplete GitHub connection leads back to the import screen", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  await page.goto(`${origin}/connect/github`);
  await expect(
    page.getByRole("heading", { name: "GitHub connection failed" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Go back" }).click();
  await expect(
    page.getByRole("button", { name: "Connect GitHub", exact: true }),
  ).toBeVisible();
});

test("a Free grant does not open public workload admission", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  const reservation = await page.request.post(
    origin + "/api/trpc/project.requestStart",
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId: 1,
          serviceId: crypto.randomUUID(),
          requestId: crypto.randomUUID(),
          catalogVersion: "2026-11-07.3",
          profileId: "free-256",
          storageBytes: 256_000_000,
        },
      },
    },
  );
  expect(reservation.status()).toBe(403);
  expect(await reservation.text()).toContain(
    "Public workload admission is closed.",
  );
  const check = await page.request.post(
    origin + "/api/trpc/project.checkExecution",
    {
      headers: { Origin: origin },
      data: {
        json: {
          projectId: 1,
          serviceId: crypto.randomUUID(),
          requestId: crypto.randomUUID(),
          action: "start",
        },
      },
    },
  );
  expect(check.status()).toBe(403);
  for (const decision of ["apply", "force"]) {
    const release = await page.request.post(
      origin + "/api/trpc/project.requestRelease",
      {
        headers: { Origin: origin },
        data: {
          json: {
            projectId: 1,
            serviceId: crypto.randomUUID(),
            requestId: crypto.randomUUID(),
            selection: "a".repeat(64),
            review: "b".repeat(64),
            decision,
          },
        },
      },
    );
    expect(release.status()).toBe(403);
  }

  for (const path of [
    "deployment.deploy",
    "app.redeploy",
    "deployment.retryPublication",
  ]) {
    const response = await page.request.post(`${origin}/api/trpc/${path}`, {
      headers: { Origin: origin },
      data: { json: { appId: 1, deploymentId: 11 } },
    });
    expect(response.status()).toBe(403);
  }
});

test("an owner sees one Free plan with a shared allowance and a UTC reset", async ({
  page,
  consoleApp: { origin },
}) => {
  await openConsole(page, origin);
  const account = page.getByRole("link", { name: "Account", exact: true });
  await expect(account).toBeVisible({ timeout: 15_000 });
  await account.click();
  await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  await expect(page.getByText("Shared across all projects")).toBeVisible();
  const usage = page.getByRole("region", { name: "Usage by project" });
  await expect(usage).toContainText("No compute used this month");
  await expect(
    usage.getByRole("link", { name: "View projects" }),
  ).toHaveAttribute("href", "/projects");
  await expect(
    page.getByText("No verified sizes on Free yet.", { exact: false }),
  ).toBeVisible();
  const reset = page.locator("time");
  await expect(reset).toHaveText(/1 \w+ \d{4} at 00:00 UTC/);
  const nextMonth = new Date();
  nextMonth.setUTCDate(1);
  nextMonth.setUTCHours(0, 0, 0, 0);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  await expect(reset).toHaveAttribute("datetime", nextMonth.toISOString());
  await page.screenshot({ path: test.info().outputPath("account.png") });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(reset).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.screenshot({ path: test.info().outputPath("account-mobile.png") });
});

test("concurrent sign-in callbacks persist one initial grant before opening Account", async ({
  page,
  browser,
  consoleApp: { origin, db, host },
}) => {
  host.identity.id = "user_concurrent";
  const otherSession = await browser.newPage();
  try {
    const callback = page.waitForRequest("**/api/auth/callback?*");
    await Promise.all([
      openConsole(page, origin),
      openConsole(otherSession, origin),
    ]);
    const replay = await page.request.get((await callback).url(), {
      maxRedirects: 0,
    });
    expect(replay.status()).toBe(400);
    const result = await db.query(`
      SELECT a.plan, g."catalogVersion", g."includedMilliCuMs"::text, g."usedMilliCuMs"::text
      FROM "UserAccounts" a LEFT JOIN "MonthlyComputeGrants" g USING ("ownerId")
      WHERE a."ownerId" = 'user_concurrent'
    `);
    expect(result.rows).toEqual([
      {
        plan: "Free",
        catalogVersion: "2026-11-07.3",
        includedMilliCuMs: "720000000000",
        usedMilliCuMs: "0",
      },
    ]);
  } finally {
    await otherSession.close();
  }
});

test("the signed-in owner alone can read their plan and usage", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  const url = `${origin}/api/trpc/account.plan`;
  expect((await page.request.get(url)).status()).toBe(401);
  host.identity.id = "user_first";
  await openConsole(page, origin);
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs" = 45000000000
    WHERE "ownerId" = 'user_first'
  `);
  await page.goto(`${origin}/account`);
  await expect(page.getByText("12.5 of 200 CU-hours used")).toBeVisible({
    timeout: 15_000,
  });

  // Sign out through the console so outstanding Account requests cannot
  // race the next navigation with an expired-session redirect.
  await page.getByRole("button", { name: /Console Owner/ }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  expect((await page.request.get(url)).status()).toBe(401);

  // The provider uses the same email for both owners.
  host.identity.id = "user_second";
  await openConsole(page, origin);
  const denied = await page.request.get(url, {
    params: { input: JSON.stringify({ json: { ownerId: "user_first" } }) },
  });
  expect(denied.status()).toBe(400);
  expect(await denied.text()).not.toContain("12.5");
  await page.goto(`${origin}/account?ownerId=user_first`);
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("12.5");
});

test("a failed initial grant rolls back the account and the owner can retry", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  host.identity.id = "user_retry";
  await db.exec(`
    ALTER TABLE "MonthlyComputeGrants" ADD CONSTRAINT "grant_failure_canary"
    CHECK ("ownerId" <> 'user_retry')
  `);
  try {
    await page.goto(origin);
    await page.getByRole("link", { name: "Log in" }).first().click();
    await expect(
      page.getByText("Account details are unavailable."),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.locator("body")).not.toContainText(
      /grant_failure_canary|200 CU-hours/,
    );
    const accounts = await db.query(
      `SELECT * FROM "UserAccounts" WHERE "ownerId" = 'user_retry'`,
    );
    expect(accounts.rows).toEqual([]);
  } finally {
    await db.exec(
      'ALTER TABLE "MonthlyComputeGrants" DROP CONSTRAINT "grant_failure_canary"',
    );
  }
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
});

test("concurrent reads renew once in UTC without carrying over the previous month's unused compute", async ({
  page,
  consoleApp: { origin, db, host },
}) => {
  host.identity.id = "user_renewal";
  await openConsole(page, origin);
  await db.exec(`
    UPDATE "MonthlyComputeGrants"
    SET "monthStart" = "monthStart" - interval '1 month', "usedMilliCuMs" = 180000000000
    WHERE "ownerId" = 'user_renewal'
  `);
  const endpoint = `${origin}/api/trpc/account.plan`;
  const responses = await Promise.all([
    page.request.get(endpoint),
    page.request.get(endpoint),
  ]);
  for (const response of responses) {
    expect(response.status()).toBe(200);
    expect((await response.json()).result.data.json).toMatchObject({
      plan: "Free",
      includedCuHours: 200,
      usedCuHours: 0,
    });
  }
  const periods = await db.query(`
    SELECT "monthStart" = date_trunc('month', now() AT TIME ZONE 'UTC')::date AS current,
           "includedMilliCuMs"::text, "usedMilliCuMs"::text
    FROM "MonthlyComputeGrants"
    WHERE "ownerId" = 'user_renewal' ORDER BY "monthStart"
  `);
  expect(periods.rows).toEqual([
    {
      current: false,
      includedMilliCuMs: "720000000000",
      usedMilliCuMs: "180000000000",
    },
    { current: true, includedMilliCuMs: "720000000000", usedMilliCuMs: "0" },
  ]);
});
