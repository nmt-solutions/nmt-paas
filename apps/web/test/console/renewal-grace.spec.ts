import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seed } from "./capacity-fixture";
import { openConsole, test, type ConsoleFixture } from "./fixture";

test.setTimeout(120_000);
test.use({
  integrations: "renewalGrace",
  trace: "off",
  video: "off",
  screenshot: "off",
});

async function at(app: ConsoleFixture, instant: string) {
  const seconds = Math.floor(Date.parse(instant) / 1000);
  app.payments!.clock.fixed = seconds;
  await app.db.exec(`
    CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT to_timestamp(${seconds}) $$;
    SET search_path = public, pg_catalog;
  `);
}

async function authorize(
  page: Page,
  app: ConsoleFixture,
  owner: string,
  instant = "2028-02-15T12:00:00Z",
) {
  await at(app, instant);
  app.host.identity.id = owner;
  const provider = app.payments!;
  await page.exposeFunction("complete", (id: string) => {
    const order = provider.orders.find((item) => item.id === id);
    if (order) return provider.callback(provider.capture(order));
    const subscription = provider.subscriptions.find((item) => item.id === id)!;
    subscription.status = "authenticated";
    subscription.payment_method = "card";
    return provider.renewalCallback(subscription);
  });
  await page.context().route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
        constructor(options) { this.options = options; }
        async open() {
          const {order_id, subscription_id, handler} = this.options;
          handler(await window.complete(order_id || subscription_id));
        }
      }`,
    }),
  );
  await openConsole(page, app.origin);
  await page.goto(app.origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await page.getByRole("button", { name: "Authorize renewal" }).click();
  await expect(
    page.getByText("Renewal authorized", { exact: false }),
  ).toBeVisible();
  return provider.subscriptions.at(-1)!;
}

type Provider = NonNullable<ConsoleFixture["payments"]>;

async function deliver(
  app: ConsoleFixture,
  event: ReturnType<Provider["event"]>,
) {
  const response = await fetch(app.origin + "/api/payments/webhook", {
    method: "POST",
    headers: event.headers,
    body: event.data,
  });
  expect(response.status).toBe(202);
}

test("a delayed debit keeps one deadline through retries and falls back with usage intact", async ({
  page,
  consoleApp: app,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const sub = await authorize(page, app, "user_delay");
  const provider = app.payments!;
  await at(app, "2028-03-02T09:00:00Z");
  await page.reload();
  const status = page
    .getByRole("status")
    .filter({ hasText: "Renewal pending" });
  await expect(status).toContainText("3 March 2028 at 00:00 UTC");
  await expect(page.getByText("2,000 CU-hours available")).toBeVisible();
  await app.db
    .exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000
    WHERE "ownerId"='user_delay' AND "monthStart"='2028-03-01'`);
  sub.status = "pending";
  const retry = provider.event(sub, "subscription.pending");
  await deliver(app, retry);
  await deliver(app, retry);
  await at(app, "2028-03-02T23:59:59Z");
  await deliver(app, provider.event(sub, "subscription.pending"));
  await page.reload();
  await expect(status).toContainText("3 March 2028 at 00:00 UTC");
  await expect(page.getByText("1,950 CU-hours available")).toBeVisible();
  await expect(page.getByText("24 CU active", { exact: true })).toBeVisible();
  // The signed delivery beats the deadline. Independent verification does not.
  sub.status = "active";
  const payment = provider.charge(sub);
  const charge = provider.event(
    sub,
    "subscription.charged",
    undefined,
    undefined,
    payment,
  );
  let blocked = false;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  provider.faults.beforeReply = async () => {
    blocked = true;
    await hold;
  };
  try {
    await deliver(app, charge);
    await expect.poll(() => blocked, { timeout: 15000 }).toBe(true);
    await at(app, "2028-03-03T00:00:00Z");
    await page.reload();
    await expect(
      page.getByText("Renewal grace ended", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Free plan" }),
    ).toBeVisible();
    await expect(page.getByText("50 of 200 CU-hours used")).toBeVisible();
    await expect(page.getByText("150 CU-hours available")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  } finally {
    delete provider.faults.beforeReply;
    release();
  }
  await at(app, "2028-03-03T00:01:00Z");
  await deliver(app, charge);
  await expect(page.getByText(/Renewal payment confirmed/)).toBeVisible({
    timeout: 25000,
  });
  await page.reload();
  await expect(page.getByText("1,950 CU-hours available")).toBeVisible();
  await expect(page.getByText("50 of 2,000 CU-hours used")).toBeVisible();

  await page.getByText("Billing", { exact: true }).click();
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  await expect(renewal).toContainText(
    "Starter until 1 April 2028 at 00:00:00 UTC",
  );
  await renewal.getByRole("button", { name: "Change next plan" }).click();
  await renewal.getByRole("button", { name: "Cancel renewal" }).click();
  await expect(renewal).toContainText("Renewal cancelled");
  await page.reload();
  await expect(page.getByText("1,950 CU-hours available")).toBeVisible();
  await at(app, "2028-04-01T00:00:00Z");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
});

for (const loss of ["halted", "revoked", "cancelled", "disputed"]) {
  test(`a ${loss} renewal ends provisional access across sign-ins`, async ({
    page,
    browser,
    consoleApp: app,
  }) => {
    const owner = "user_loss_" + loss;
    const sub = await authorize(page, app, owner);
    const provider = app.payments!;
    await at(app, "2028-03-01T01:00:00Z");
    await page.reload();
    await expect(page.getByText(/Renewal pending/)).toBeVisible();
    await app.db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=900000000000
      WHERE "ownerId"=$1 AND "monthStart"='2028-03-01'`,
      [owner],
    );
    if (loss === "disputed") {
      const payment = provider.charge(sub);
      await deliver(app, provider.event(payment, "payment.dispute.created"));
      await deliver(
        app,
        provider.event(
          sub,
          "subscription.charged",
          undefined,
          undefined,
          payment,
        ),
      );
    } else {
      sub.status = loss;
      await deliver(app, provider.event(sub, "subscription." + loss));
      await deliver(app, provider.event(sub, "subscription.activated"));
    }
    await page.reload();
    await expect(page.getByText(/Renewal grace ended/)).toBeVisible();
    await expect(page.getByText("250 of 200 CU-hours used")).toBeVisible();
    await expect(
      page.getByText("0 CU-hours available", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
    await expect(page.getByText(/no extra charge for grace/i)).toBeVisible();

    const other = await browser.newPage();
    try {
      app.host.identity.id = owner + "_other";
      await openConsole(other, app.origin);
      await other.goto(app.origin + "/account");
      await expect(other.getByText("200 CU-hours available")).toBeVisible();
      await expect(other.getByText(/Renewal grace ended/)).toHaveCount(0);
    } finally {
      await other.close();
    }
    await page.reload();
    await expect(page.getByText(/Renewal grace ended/)).toBeVisible();
  });
}

test("the worker stops a Starter app at the deadline and late settlement lets its owner reopen the same disk", async ({
  page,
  consoleApp: app,
}) => {
  const { db, host, origin, payments } = app;
  page.setDefaultTimeout(15000);
  const refresh = await seed(db, host, 8000);
  await db.exec(`INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
      VALUES ('user_capacity','user_capacity',456,'completed')`);
  const sub = await authorize(
    page,
    app,
    "user_capacity",
    new Date().toISOString(),
  );
  await db.exec("RESET search_path; DROP FUNCTION public.clock_timestamp()");
  await page.goto(origin + "/projects");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Hardware for Store").click();
  await dialog.getByLabel("CPU and memory").selectOption("standard-1g");
  await button("Save hardware").click();
  await button("Secrets for Store").click();
  await dialog.getByLabel("Secret name").fill("INSTALL_TOKEN");
  await dialog.getByLabel("Used by").selectOption("build");
  await dialog.getByLabel("Secret value").fill(randomUUID());
  await button("Save secret").click();
  await expect(button("Check INSTALL_TOKEN")).toBeVisible();
  await button("Close dialog").click();
  await button("Source for Store").click();
  await dialog.getByLabel("GitHub repository").selectOption("4567");
  await button("Save source").click();

  await button("Release Store").click();
  await refresh();
  await button("Build and run").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 30000,
  });
  await button("Stop service").click();
  await expect(dialog.getByRole("status")).toHaveText("Service stopped");
  await button("Close dialog").click();

  // Start in grace without visiting Account. Keep the guest clock moving
  // and the host preflight fresh on both sides of the deadline.
  const deadline = (sub.start_at + 48 * 3600) * 1000;
  async function advance(ms: number) {
    await refresh();
    payments!.clock.fixed = ms / 1000;
    await db.exec(`
        CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
          LANGUAGE sql VOLATILE AS $$ SELECT pg_catalog.clock_timestamp() +
            ${ms - Date.now()} * interval '1 millisecond' $$;
        SET search_path = public, pg_catalog;
        UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp()
      `);
  }
  await advance(deadline - 90_000);
  await button("Release Store").click();
  await button("Start service").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 30000,
  });
  const [first] = host.workload.vms.values();
  const endpoint = host.releases.url + "?service=" + first!.serviceId + "&data";
  const marker = randomUUID();
  expect(
    (await page.request.post(endpoint, { data: JSON.stringify(marker) })).ok(),
  ).toBe(true);
  await button("Close dialog").click();
  await advance(deadline);
  await expect.poll(() => host.workload.vms.size, { timeout: 15000 }).toBe(0);
  expect((await page.request.get(endpoint)).status()).toBe(503);
  await page.reload();
  await button("Release Store").click();
  await expect(dialog.getByRole("status")).toHaveText(
    "Paused · Size unavailable on Free",
  );
  await expect(button("Start service")).toHaveCount(0);
  await button("Close dialog").click();
  await deliver(
    app,
    payments!.event(
      sub,
      "subscription.charged",
      undefined,
      undefined,
      payments!.charge(sub),
    ),
  );
  await page.goto(origin + "/account");
  await expect(page.getByText(/Renewal payment confirmed/)).toBeVisible({
    timeout: 25000,
  });
  await page.goto(origin + "/projects");
  await button("Release Store").click();
  await button("Start service").click();
  await expect(dialog.getByRole("status")).toHaveText("Running", {
    timeout: 20000,
  });
  expect([...host.workload.vms.values()]).toMatchObject([
    { volumeId: first!.volumeId },
  ]);
  expect(await (await page.request.get(endpoint)).text()).toBe(marker);
});
