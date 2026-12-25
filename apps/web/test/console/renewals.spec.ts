import { expect, type Browser } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({
  integrations: "payments",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test.afterEach(async ({ consoleApp: { db, payments } }) => {
  payments!.clock.fixed = 0;
  await db.exec(
    "RESET search_path; DROP FUNCTION IF EXISTS public.clock_timestamp()",
  );
});

test.beforeEach(async ({ consoleApp: { db, payments } }) => {
  payments!.clock.fixed = Date.parse("2028-02-15T12:00:00Z") / 1000;
  await db.exec(`
    CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-15T12:00:00Z'::timestamptz $$;
    SET search_path = public, pg_catalog;
  `);
});

async function expectRenewalIsPrivate(
  browser: Browser,
  origin: string,
  quoteId: string,
  offerKey?: string,
) {
  // Billing refreshes in the background. Keep the first owner's cookies
  // intact so a session-expired redirect cannot interrupt the other login.
  const other = await browser.newPage({
    viewport: { width: 375, height: 812 },
  });
  try {
    await openConsole(other, origin);
    await other.goto(origin + "/account");
    await other.getByText("Billing", { exact: true }).click();
    await expect(other.getByText("200 CU-hours available")).toBeVisible();
    await expect(
      other.getByRole("region", { name: "Monthly renewal" }),
    ).toHaveCount(0);

    for (const action of ["beginRenewal", "checkRenewal"]) {
      const response = await other.request.post(
        origin + "/api/trpc/account." + action,
        {
          headers: { Origin: origin },
          data: { json: { quoteId } },
        },
      );
      expect(response.status()).toBe(409);
    }
    if (offerKey) {
      const response = await other.request.post(
        origin + "/api/trpc/account.schedulePlanChange",
        {
          headers: { Origin: origin },
          data: { json: { offerKey } },
        },
      );
      expect(response.status()).toBe(409);
    }
  } finally {
    await other.close();
  }
}

test("a February capture racing the UTC reset stays under review without funding March", async ({
  page,
  consoleApp: { host, db, origin, payments },
}) => {
  const provider = payments!;
  host.identity.id = "user_reset_purchase";
  const before = provider.orders.length;
  provider.clock.fixed = Date.parse("2028-02-29T23:59:59Z") / 1000;
  await db.exec(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-29T23:59:59Z'::timestamptz $$;`);
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.Razorpay = class {open(){}}",
    }),
  );
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_reset_purchase'`);
  await page.goto(origin + "/account");
  await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  const order = provider.orders.at(-1)!;
  const payment = provider.capture(order);
  const event = provider.event(payment);
  const deliver = async () => {
    const response = await fetch(origin + "/api/payments/webhook", {
      method: "POST",
      headers: event.headers,
      body: event.data,
    });
    return response.status;
  };

  // Pause the actual capture read while two Account requests open March.
  let checking = false;
  let releasePayment!: () => void;
  const pending = new Promise<void>((resolve) => {
    releasePayment = resolve;
  });
  provider.faults.beforePaymentList = async () => {
    checking = true;
    await pending;
  };
  const checked = page.waitForResponse((response) =>
    response.url().includes("account.checkPayment"),
  );
  try {
    await page.getByRole("button", { name: "Check payment" }).click();
    await expect.poll(() => checking).toBe(true);
    provider.clock.fixed = Date.parse("2028-03-01T00:00:00Z") / 1000;
    await db.exec(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:00:00Z'::timestamptz $$;`);
    const plan = () => page.request.get(origin + "/api/trpc/account.plan");
    const [first, second, ack] = await Promise.all([plan(), plan(), deliver()]);
    expect(ack).toBe(202);
    for (const response of [first, second]) {
      expect((await response.json()).result.data.json).toMatchObject({
        includedCuHours: 200,
        usedCuHours: 0,
        extensions: [],
      });
    }
  } finally {
    delete provider.faults.beforePaymentList;
    releasePayment();
  }
  expect((await checked).ok()).toBe(true);
  expect(await deliver()).toBe(202);
  await page.reload();
  await billing.click();
  await expect(
    page.getByText("Payment under review", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  await expect(page.getByText("0 of 200 CU-hours used")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Resume checkout" }),
  ).toHaveCount(0);
  expect(provider.orders).toHaveLength(before + 1);
  const grants =
    await db.query(`SELECT "monthStart"::text, "usedMilliCuMs"::text
    FROM "MonthlyComputeGrants" WHERE "ownerId"='user_reset_purchase' ORDER BY "monthStart"`);
  expect(grants.rows).toEqual([
    { monthStart: "2028-02-01", usedMilliCuMs: "720000000000" },
    { monthStart: "2028-03-01", usedMilliCuMs: "0" },
  ]);
});

test("a Free owner pays only for February and reviews March renewal separately after reload", async ({
  browser,
  page,
  consoleApp: { host, db, origin, payments },
}) => {
  host.identity.id = "user_monthly";
  const before = payments!.subscriptions.length;
  await page.setViewportSize({ width: 375, height: 812 });
  let dismiss = true;
  let authorize = false;
  const opened: string[] = [];
  await page.exposeFunction("renew", (id: string, methods: string[]) => {
    expect(methods).toEqual(["card"]);
    opened.push(id);
    if (!authorize) return null;
    const subscription = payments!.subscriptions.find(
      (item) => item.id === id,
    )!;
    subscription.status = "authenticated";
    subscription.payment_method = "card";
    return payments!.renewalCallback(subscription);
  });
  await page.exposeFunction("pay", (id: string) => {
    if (dismiss) return null;
    const order = payments!.orders.find((item) => item.id === id)!;
    return payments!.callback(payments!.capture(order));
  });
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
        constructor(options) { this.options = options; }
        async open() {
          const { subscription_id,config } = this.options;
          const reply = subscription_id
            ? await window.renew(subscription_id,config.display.blocks.renewal.instruments.map(item=>item.method))
            : await window.pay(this.options.order_id);
          if (reply) this.options.handler(reply);
          else this.options.modal.ondismiss();
        }
      }`,
    }),
  );
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000
    WHERE "ownerId"='user_monthly'`);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByRole("button", { name: "Review quote" }).click();
  const quote = page.getByRole("region", { name: "Starter quote" });
  await expect(quote).toContainText("₹500.01 now");
  await expect(quote).toContainText(
    "900 additional CU-hours until 1 March 2028 at 00:00:00 UTC",
  );
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Awaiting payment")).toBeInViewport();
  await billing.click();
  await expect(page.getByText("50 of 200 CU-hours used")).toBeVisible();
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  await expect(renewal).toHaveCount(0);
  dismiss = false;
  await page.getByRole("button", { name: "Resume checkout" }).click();
  await expect(page.getByText("Payment confirmed")).toBeVisible({
    timeout: 10000,
  });
  expect(payments!.orders.at(-1)!.amount).toBe(50001);
  await page.reload();
  await expect(page.getByText("Renewal is not set up.")).toBeInViewport();
  await expect(page.getByText(/Paid until 1 March 2028/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Authorize renewal" }),
  ).toHaveCount(0);
  await billing.click();
  await expect(page.getByText("50 of 1,100 CU-hours used")).toBeVisible();
  await expect(renewal).toContainText("Renewal is not set up.");
  await expect(renewal).toContainText(
    "₹1,000.01 per month from 1 March 2028 at 00:00:00 UTC",
  );
  await expect(renewal).toContainText("2,000 CU-hours");
  await expect(renewal).toContainText("12 monthly payments");
  expect(payments!.subscriptions).toHaveLength(before);
  await page.route(
    "https://checkout.razorpay.com/**",
    (route) => route.abort(),
    { times: 1 },
  );
  await page.reload();
  await billing.click();
  await expect(renewal.getByRole("alert")).toContainText(
    "Reload to authorize renewal",
  );
  await expect(page.getByText("1,050 CU-hours available")).toBeVisible();
  await expect(
    renewal.getByRole("button", { name: "Authorize renewal" }),
  ).toBeDisabled();
  await page.reload();
  await billing.click();
  await renewal.getByRole("button", { name: "Authorize renewal" }).click();
  await expect.poll(() => opened.length).toBe(1);
  await page.reload();
  await expect(page.getByText(/Authorization incomplete/)).toBeInViewport();
  await billing.focus();
  await page.keyboard.press("Enter");
  await expect(renewal).toContainText("Authorization incomplete");
  await expect(page.getByText("1,050 CU-hours available")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  authorize = true;
  await renewal.getByRole("button", { name: "Resume authorization" }).click();
  await expect(renewal).toContainText("Renewal authorized");
  expect(opened).toEqual([opened[0], opened[0]]);
  await page.reload();
  await expect(page.getByText(/Renewal authorized/)).toBeInViewport();
  await billing.click();
  await expect(renewal).toContainText("Renewal authorized");
  await expect(page.getByText("50 of 1,100 CU-hours used")).toBeVisible();
  await expect(
    renewal.getByRole("button", { name: "Resume authorization" }),
  ).toHaveCount(0);
  const quoteId = payments!.orders.at(-1)!.receipt;
  host.identity.id = "user_monthly_other";
  await expectRenewalIsPrivate(browser, origin, quoteId);
  await expect(renewal).toContainText("Renewal authorized");
});

test("failed renewal setup and a cancelled mandate keep the paid period and usage intact", async ({
  page,
  consoleApp,
}) => {
  const { host, origin, db, payments } = consoleApp;
  host.identity.id = "user_incomplete";
  const provider = payments!;
  const before = provider.subscriptions.length;
  await page.exposeFunction("buy", (orderId: string) => {
    const order = provider.orders.find((row) => row.id === orderId)!;
    return provider.callback(provider.capture(order));
  });
  await page.context().route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
      constructor(options){ this.options=options; }
      async open(){
        if (this.options.order_id) this.options.handler(await window.buy(this.options.order_id));
        else this.options.modal.ondismiss();
      }
    }`,
    }),
  );
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_incomplete'`);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("900 CU-hours available")).toBeVisible({
    timeout: 10000,
  });
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  const quoteId = provider.orders.at(-1)!.receipt;
  const endpoint = origin + "/api/trpc/account.beginRenewal";
  for (const override of [
    { amount: 1 },
    { planId: "plan_fake" },
    { ownerId: "another" },
    { startsOn: "2099-01-01" },
  ]) {
    const response = await page.request.post(endpoint, {
      headers: { Origin: origin },
      data: { json: { quoteId, ...override } },
    });
    expect(response.status()).toBe(400);
  }
  provider.faults.loseCreate = true;
  await renewal.getByRole("button", { name: "Authorize renewal" }).click();
  await expect(renewal).toContainText("Checking renewal setup");
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Authorization incomplete");
  await expect(page.getByText("200 of 1,100 CU-hours used")).toBeVisible();
  await expect(
    renewal.getByRole("button", { name: "Authorize renewal" }),
  ).toHaveCount(0);
  const otherTab = await page.context().newPage();
  await otherTab.goto(origin + "/account");
  await otherTab.getByText("Billing", { exact: true }).click();
  await expect(otherTab.getByText(/Checking renewal setup/)).toBeVisible();
  await Promise.all(
    [page, otherTab].map((tab) =>
      tab.getByRole("button", { name: "Check renewal" }).click(),
    ),
  );
  await expect(
    otherTab.getByRole("button", { name: "Resume authorization" }),
  ).toBeEnabled();
  await otherTab.close();
  await expect(
    renewal.getByRole("button", { name: "Resume authorization" }),
  ).toBeEnabled();

  const sub = provider.subscriptions.at(-1)!;
  const callback = { quoteId, ...provider.renewalCallback(sub) };
  const respond = (data: unknown) =>
    page.request.post(origin + "/api/payments/checkout", {
      headers: { Origin: origin },
      data,
    });
  expect(
    (
      await respond({ ...callback, razorpay_signature: "0".repeat(64) })
    ).status(),
  ).toBe(400);
  expect(
    (
      await respond({ ...callback, razorpay_subscription_id: "sub_other" })
    ).status(),
  ).toBe(400);
  provider.faults.offline = true;
  try {
    expect((await respond(callback)).status()).toBe(503);
  } finally {
    provider.faults.offline = false;
  }
  expect((await respond(callback)).status()).toBe(204);
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Authorization incomplete");
  sub.status = "cancelled";
  const event = provider.event(sub, "subscription.cancelled");
  const post = (body: string) =>
    fetch(origin + "/api/payments/webhook", {
      method: "POST",
      headers: event.headers,
      body,
    });
  expect((await post(event.data + " ")).status).toBe(401);
  provider.faults.offline = true;
  try {
    expect((await post(event.data)).status).toBe(202);
    expect((await post(event.data)).status).toBe(202);
    await page.goto("about:blank");
    consoleApp.origin = await consoleApp.restart();
  } finally {
    provider.faults.offline = false;
  }
  // Advance beyond an interrupted worker claim with no customer retry.
  await db.exec(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT '2028-02-15T12:01:00Z'::timestamptz $$;`);
  await page.goto(consoleApp.origin + "/account");
  await billing.click();
  await expect(renewal).toContainText("Renewal cancelled", { timeout: 15000 });
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Renewal cancelled");
  await expect(page.getByText("900 CU-hours available")).toBeVisible();
  await expect(page.getByText("Payment confirmed")).toBeVisible();
  expect(provider.subscriptions).toHaveLength(before + 1);
});

test("the owner explicitly replaces Starter and can recover an interrupted cancellation after reload", async ({
  page,
  consoleApp: { host, origin, payments, db },
}) => {
  host.identity.id = "user_replace";
  const provider = payments!;
  const before = provider.subscriptions.length;
  await page.exposeFunction("complete", (id: string) => {
    const order = provider.orders.find((item) => item.id === id);
    if (order) return provider.callback(provider.capture(order));
    const subscription = provider.subscriptions.find((item) => item.id === id)!;
    subscription.status = "authenticated";
    subscription.payment_method = "card";
    return provider.renewalCallback(subscription);
  });
  await page.route("https://checkout.razorpay.com/**", (route) =>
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
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  const review = page.getByRole("button", { name: "Review quote" });
  const checkout = page.getByRole("button", { name: "Checkout" });
  await review.click();
  await checkout.click();
  await renewal.getByRole("button", { name: "Authorize renewal" }).click();
  await expect(renewal).toContainText("Renewal authorized");
  const previous = provider.subscriptions.at(-1)!;
  await page.getByLabel("Quote for").selectOption({ label: "Pro plan" });
  await review.click();
  await checkout.click();
  await expect(renewal).toContainText("Starter may still renew");
  expect(previous.status).toBe("authenticated");
  provider.faults.loseCancellation = true;
  await renewal.getByRole("button", { name: "Replace renewal" }).click();
  await expect(renewal).toContainText("Checking cancellation");
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Checking cancellation");
  await expect(page.getByText("4,100 CU-hours available")).toBeVisible();
  await renewal.getByRole("button", { name: "Check renewal" }).click();
  await expect(renewal).toContainText("Starter renewal stopped");
  await renewal.getByRole("button", { name: "Resume authorization" }).click();
  await expect(renewal).toContainText("Renewal authorized");
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Renewal authorized");
  await expect(renewal).toContainText("₹4,000.02 per month");
  expect(
    provider.subscriptions.slice(before).map((item) => item.status),
  ).toEqual(["cancelled", "authenticated"]);

  provider.clock.fixed = Date.parse("2028-03-01T00:05:00Z") / 1000;
  await db.exec(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:05:00Z'::timestamptz $$;`);
  async function deliver(event: ReturnType<typeof provider.event>) {
    const result = await fetch(origin + "/api/payments/webhook", {
      method: "POST",
      headers: event.headers,
      body: event.data,
    });
    expect(result.status).toBe(202);
  }
  const next = provider.subscriptions.at(-1)!;
  const duplicate = provider.charge(previous);
  for (const [subscription, payment] of [
    [previous, duplicate],
    [next, provider.charge(next)],
  ] as const) {
    const event = provider.event(
      subscription,
      "subscription.charged",
      undefined,
      undefined,
      payment,
    );
    await deliver(event);
    await deliver(event);
  }
  await expect
    .poll(
      () => provider.refunds.some((row) => row.payment_id === duplicate.id),
      { timeout: 15000 },
    )
    .toBe(true);
  await page.reload();
  await billing.click();
  await expect(page.getByText("Refund pending · ₹1,000.01")).toBeVisible();
  const refund = provider.refunds.find(
    (row) => row.payment_id === duplicate.id,
  )!;
  refund.status = "processed";
  duplicate.amount_refunded = duplicate.amount;
  duplicate.refund_status = "full";
  duplicate.status = "refunded";
  await deliver(provider.event(duplicate, "refund.processed"));
  await expect(page.getByText("Renewal refunded · ₹1,000.01")).toBeVisible({
    timeout: 15000,
  });
  await page.reload();
  await billing.click();
  await expect(page.getByText("Renewal refunded · ₹1,000.01")).toBeVisible();
  await expect(page.getByText("8,000 CU-hours available")).toBeVisible();
  await expect(page.getByText(/Renewal payment confirmed/)).toBeVisible();
  expect(
    provider.refundRequests.filter((id) => id === duplicate.id),
  ).toHaveLength(1);
});

test("schedule Starter, confirm a new renewal and cancel at the March boundary across tabs", async ({
  browser,
  page,
  consoleApp: { host, origin, payments, db },
}) => {
  host.identity.id = "user_scheduled";
  const provider = payments!;
  const before = provider.subscriptions.length;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.exposeFunction("complete", (id: string) => {
    const order = provider.orders.find((row) => row.id === id);
    if (order) return provider.callback(provider.capture(order));
    const sub = provider.subscriptions.find((row) => row.id === id)!;
    sub.status = "authenticated";
    sub.payment_method = "card";
    return provider.renewalCallback(sub);
  });
  await page.context().route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
      constructor(options) { this.options=options; }
      async open() {
        const {order_id, subscription_id, handler}=this.options;
        handler(await window.complete(order_id || subscription_id));
      }
    }`,
    }),
  );
  await openConsole(page, origin);
  await db.exec(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000 WHERE "ownerId"='user_scheduled'`,
  );
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.getByLabel("Quote for").selectOption({ label: "Pro plan" });
  await button("Review quote").click();
  await button("Checkout").click();
  await button("Authorize renewal").click();
  await expect(renewal).toContainText("Renewal authorized");
  await button("Change next plan").click();
  await expect(renewal).toContainText("Starter · ₹1,000.01 per month");
  const stale = await page.context().newPage();
  await stale.goto(origin + "/account");
  await stale.getByText("Billing", { exact: true }).click();
  await stale.getByRole("button", { name: "Change next plan" }).click();
  // Hold a real second consent request until the following period.
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const change = "**/api/trpc/account.schedulePlanChange**";
  await stale.route(change, async (route) => {
    await blocked;
    await route.continue();
  });
  const sent = stale.waitForRequest(change);
  await stale.getByRole("button", { name: "Schedule Starter" }).click();
  const body = (await sent).postDataJSON();
  const offerKey = (body[0] ?? body).json.offerKey;
  expect(offerKey).toMatch(/^[a-f0-9]{64}$/);
  host.identity.id = "user_other_schedule";
  await expectRenewalIsPrivate(
    browser,
    origin,
    provider.orders.at(-1)!.receipt,
    offerKey,
  );
  host.identity.id = "user_scheduled";
  expect(provider.subscriptions.at(-1)?.status).toBe("authenticated");
  await button("Schedule Starter").click();
  await expect(renewal).toContainText("Authorization needed");
  await page.reload();
  await expect(
    page.getByText("Starter renewal needs authorization."),
  ).toBeVisible();
  await billing.click();
  await expect(renewal).toContainText("Pro until 1 March 2028 at 00:00:00 UTC");
  await expect(renewal).toContainText(
    "Starter from 1 March 2028 at 00:00:00 UTC",
  );
  await expect(page.getByText("50 of 4,100 CU-hours used")).toBeVisible();
  expect(provider.subscriptions.at(-1)!.status).toBe("cancelled");
  await button("Authorize Starter renewal").click();
  await expect(renewal).toContainText("Renewal authorized");
  const other = await page.context().newPage();
  await other.goto(origin + "/account");
  await other.getByText("Billing", { exact: true }).click();
  await other.getByRole("button", { name: "Change next plan" }).click();
  await button("Change next plan").click();
  provider.faults.loseCancellation = true;
  await button("Cancel renewal").click();
  await expect(renewal).toContainText("Checking cancellation");
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Free from 1 March 2028 at 00:00:00 UTC");
  await other.getByRole("button", { name: "Cancel renewal" }).click();
  await expect(
    other.getByRole("region", { name: "Monthly renewal" }),
  ).toContainText("Renewal cancelled");
  await page.reload();
  await expect(page.getByText(/Free from 1 March 2028/)).toBeVisible();
  await billing.click();
  await expect(renewal).toContainText("Renewal cancelled");
  await expect(page.getByText("4,050 CU-hours available")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await db.exec(`CREATE OR REPLACE FUNCTION public.clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT '2028-03-01T00:00:00Z'::timestamptz $$;`);
  await page.reload();
  await billing.click();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  const rejected = stale.waitForResponse(change);
  release();
  expect((await rejected).status()).toBe(409);
  await stale.close();
  await expect(
    page.getByText("Renewal cancelled for 1 March 2028 at 00:00:00 UTC."),
  ).toBeVisible();
  expect(
    provider.subscriptions.slice(before).map((item) => item.status),
  ).toEqual(["cancelled", "cancelled"]);
  await other.close();
});

test("a paid upgrade keeps usage and Pro profiles when separate renewal authorization fails", async ({
  browser,
  page,
  consoleApp: { host, db, origin, payments },
}) => {
  host.identity.id = "user_upgrade";
  const provider = payments!;
  const before = provider.subscriptions.length;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.exposeFunction("buy", (id: string) => {
    const order = provider.orders.find((item) => item.id === id)!;
    return provider.callback(provider.capture(order));
  });
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
        constructor(options) { this.options = options; }
        async open() {
          if (this.options.order_id) this.options.handler(await window.buy(this.options.order_id));
          else this.options.modal.ondismiss();
        }
      }`,
    }),
  );
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000
    WHERE "ownerId"='user_upgrade'`);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  const review = page.getByRole("button", { name: "Review quote" });
  const checkout = page.getByRole("button", { name: "Checkout" });
  await review.click();
  await checkout.click();
  await expect(page.getByText("1,050 CU-hours available")).toBeVisible();
  await page.getByLabel("Quote for").selectOption({ label: "Pro plan" });
  await review.click();
  const quote = page.getByRole("region", { name: "Pro quote" });
  await expect(quote).toContainText("₹1,500.01 now");
  await expect(quote).toContainText("3,000 additional CU-hours");
  await expect(quote).toContainText("Separate consent for replacement renewal");
  await checkout.click();
  await expect(page.getByText("4,050 CU-hours available")).toBeVisible();
  expect(provider.orders.at(-1)!.amount).toBe(150001);
  expect(provider.subscriptions).toHaveLength(before);
  await page.reload();
  await billing.click();
  const renewal = page.getByRole("region", { name: "Monthly renewal" });
  await expect(renewal).toContainText("₹4,000.02 per month from 1 March 2028");
  provider.faults.loseCreate = true;
  await renewal.getByRole("button", { name: "Authorize Pro renewal" }).click();
  await expect(renewal.getByRole("alert")).toContainText(
    "Your current plan is paid",
  );
  await page.reload();
  await billing.click();
  await expect(renewal).toContainText("Authorization incomplete");
  await renewal.getByRole("button", { name: "Check renewal" }).click();
  await renewal.getByRole("button", { name: "Resume authorization" }).click();
  await expect(renewal).toContainText("Authorization incomplete");
  await expect(page.getByText("50 of 4,100 CU-hours used")).toBeVisible();
  await expect(page.getByText("4,050 CU-hours available")).toBeVisible();
  const pro = page.getByRole("listitem").filter({ hasText: "Pro profiles" });
  await expect(pro).toContainText("Current plan");
  await pro.getByText("Pro profiles").click();
  await expect(
    pro.getByText("4 vCPU · 8 GB · 4 CU", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  expect(provider.subscriptions).toHaveLength(before + 1);
  const quoteId = provider.orders.at(-1)!.receipt;
  host.identity.id = "user_other_upgrade";
  await expectRenewalIsPrivate(browser, origin, quoteId);
  await expect(renewal).toContainText("Authorization incomplete");
  expect(provider.subscriptions).toHaveLength(before + 1);
});
