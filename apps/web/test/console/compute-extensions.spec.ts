import { expect } from "@playwright/test";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { openConsole, test } from "./fixture";
import { seed } from "./capacity-fixture";

test.use({
  integrations: "release",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test.afterEach(async ({ consoleApp: { db } }) => {
  await db.exec(
    "RESET search_path; DROP FUNCTION IF EXISTS public.clock_timestamp()",
  );
});

async function grant(
  databaseURL: string,
  ownerId: string,
  terms:
    | { cuHours: number; months?: number }
    | { plan: "Starter"; includedMilliCuMs: number },
) {
  if (new URL(databaseURL).hostname !== "127.0.0.1")
    throw new Error("Expected loopback database");
  const worker = fork(
    new URL("./compute-purchase.fixture.ts", import.meta.url),
    [],
    {
      execArgv: ["--import", "./tests/server-only.mjs", "--import", "tsx"],
      env: {
        NODE_ENV: "test",
        DOTENV_CONFIG_PATH: "__no_dotenv__",
        DEV_DATABASE_URL: databaseURL,
        PROD_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unused",
        BASE_DOMAIN: "fixture.invalid",
      },
    },
  );
  const ended = once(worker, "exit");
  worker.send({ ownerId, purchaseId: randomUUID(), ...terms });
  const [code] = await ended;
  expect(code).toBe(0);
}

test("Account renews included compute at midnight UTC on a leap year and preserves purchase terms", async ({
  page,
  consoleApp: { db, host, origin, databaseURL },
}) => {
  test.setTimeout(120_000);
  host.identity.id = "user_extensions";
  await openConsole(page, origin);
  // Only the isolated PGlite session sees this clock.
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-29T23:59:59.999Z'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
  await page.getByRole("link", { name: "Account", exact: true }).click();
  const reset = page.locator("time").first();
  await expect(reset).toHaveAttribute("datetime", "2028-03-01T00:00:00.000Z", {
    timeout: 15000,
  });
  await db.exec(`
    UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=36000000000
    WHERE "ownerId"='user_extensions' AND "monthStart"='2028-02-01';
  `);
  await page.reload();
  await expect(page.getByText("190 CU-hours available")).toBeVisible();
  const buy = (cuHours: number, months?: number) =>
    grant(databaseURL, host.identity.id, { cuHours, months });
  await buy(500, 1);
  await buy(100);
  await page.reload();
  await expect(page.getByText("790 CU-hours available")).toBeVisible();
  await expect(
    page.getByText("190 of 200 included CU-hours left"),
  ).toBeVisible();
  const terms = page.getByText("Purchased compute", { exact: true });
  await terms.click();
  const purchases = page.getByRole("list", { name: "Compute extensions" });
  const short = purchases
    .getByRole("listitem")
    .filter({ hasText: "No carry-forward" });
  const longer = purchases
    .getByRole("listitem")
    .filter({ hasText: "Carries forward 1 month" });
  await expect(short).toContainText("100 of 100 CU-hours left");
  await expect(short).toContainText("Expires 1 March 2028 at 00:00 UTC");
  await expect(longer).toContainText("500 of 500 CU-hours left");
  await expect(longer).toContainText("Expires 1 April 2028 at 00:00 UTC");
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:00:00Z'::timestamptz $$;
  `);
  await page.reload();
  await expect(reset).toHaveAttribute("datetime", "2028-04-01T00:00:00.000Z");
  await expect(page.getByText("0 CU-hours used this month")).toBeVisible();
  await expect(page.getByText("700 CU-hours available")).toBeVisible();
  await terms.click();
  await expect(short).toContainText("Expired 1 March 2028 at 00:00 UTC");
  await expect(longer).toContainText("500 of 500 CU-hours left");
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000
    WHERE "ownerId"='user_extensions' AND "monthStart"='2028-03-01'`);
  await grant(databaseURL, host.identity.id, {
    plan: "Starter",
    includedMilliCuMs: 3960000000000,
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Starter plan" }),
  ).toBeVisible();
  await expect(page.getByText("50 CU-hours used this month")).toBeVisible();
  await expect(
    page.getByText("1,050 of 1,100 included CU-hours left"),
  ).toBeVisible();
  await expect(page.getByText("1,550 CU-hours available")).toBeVisible();
  await terms.click();
  await expect(longer).toContainText("Expires 1 April 2028 at 00:00 UTC");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test("a build and its app share the purchased balance after included compute runs out", async ({
  page,
  consoleApp: { db, host, origin, databaseURL },
}) => {
  test.setTimeout(150000);
  await seed(db, host, 8000);
  await openConsole(page, origin);
  await db.exec(`
      INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_capacity','user_capacity',456,'completed');
      UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
      WHERE "ownerId"='user_capacity';
    `);
  await page.goto(origin + "/account");
  await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
  await grant(databaseURL, host.identity.id, { cuHours: 100 });
  await page.reload();
  await expect(page.getByText("100 CU-hours available")).toBeVisible();
  await expect(page.getByText(/Usage quota exhausted/)).toHaveCount(0);
  host.workload.elapsed = (scope) => (scope.workload === "build" ? 3600 : 7200);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await page.goto(origin + "/projects");
  await button("Hardware for Store").click();
  await button("Save hardware").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();
  await button("Release Store").click();
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 30000,
  });
  expect(host.workload.vms.size).toBe(1);
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  expect(host.workload.vms.size).toBe(0);
  await page.goto(origin + "/account");
  await page.reload();
  await expect(
    page.getByText("200.002 CU-hours used this month"),
  ).toBeVisible();
  await expect(page.getByText("99.998 CU-hours available")).toBeVisible();
  await page.getByText("Purchased compute", { exact: true }).click();
  await expect(page.getByText("99.998 of 100 CU-hours left")).toBeVisible();
  await page.getByLabel("Exact units").check();
  await expect(
    page.getByRole("region", { name: "Usage by project" }),
  ).toContainText("Total used720,007,200,000");
});
