import { expect } from "@playwright/test";
import { openConsole, test } from "./fixture";

test.setTimeout(120_000);
test.use({
  integrations: "payments",
  trace: "off",
  video: "off",
  screenshot: "off",
});

test("an owner can resume one pending Order after reload without gaining compute", async ({
  page,
  consoleApp: { host, origin, payments },
}) => {
  host.identity.id = "user_order";
  await page.setViewportSize({ width: 375, height: 812 });
  const opened: string[] = [];
  await page.exposeFunction("checkoutOpened", (orderId: string) => {
    opened.push(orderId);
  });
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
      constructor(options) { this.options = options; }
      async open() {
        await window.checkoutOpened(this.options.order_id);
        this.options.modal.ondismiss();
      }
    }`,
    }),
  );
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  await expect(
    page.getByRole("region", { name: "100 CU-hour quote" }),
  ).toBeVisible();
  const account = origin + "/api/trpc/account.";
  const receipt = (await (await page.request.get(account + "billing")).json())
    .result.data.json.quote;
  for (const override of [
    { ownerId: "user_foreign" },
    { amount: 1 },
    { cuHours: 2000 },
    { mode: "live" },
  ]) {
    const forged = await page.request.post(account + "checkout", {
      headers: { Origin: origin },
      data: { json: { quoteId: receipt.id, ...override } },
    });
    expect(forged.status()).toBe(400);
  }
  await page.getByRole("button", { name: "Checkout" }).click({ timeout: 5000 });
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  const orderId = payments!.orders.at(-1)!.id;
  await expect.poll(() => opened).toEqual([orderId]);
  await page.reload();
  await billing.click();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  const resume = page.getByRole("button", { name: "Resume checkout" });
  await resume.click();
  await expect.poll(() => opened).toEqual([orderId, orderId]);
  await expect(resume).toBeEnabled();
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  expect(
    payments!.orders
      .filter((order) => order.receipt === receipt.id)
      .map(({ amount, currency }) => ({ amount, currency })),
  ).toEqual([{ amount: 15000, currency: "INR" }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test("a verified checkout restores compute, an invalid callback and a redirect cannot", async ({
  page,
  consoleApp: { host, db, origin, payments },
}) => {
  host.identity.id = "user_paid_extension";
  await page.exposeFunction("completePurchase", (orderId: string) => {
    const order = payments!.orders.find((order) => order.id === orderId)!;
    return payments!.callback(payments!.capture(order));
  });
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.Razorpay = class {
      constructor(options) { this.options = options; }
      async open() {
        const reply = await window.completePurchase(this.options.order_id);
        this.options.handler(reply);
      }
    }`,
    }),
  );
  await openConsole(page, origin);
  await db.exec(`UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"='user_paid_extension'`);
  await page.goto(origin + "/account?success=true");
  await expect(page.getByText(/Usage quota exhausted/)).toBeVisible();
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "500 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(
    page.getByText("Payment confirmed", { exact: true }),
  ).toBeVisible({ timeout: 10000 });
  await expect(page.getByText("500 CU-hours available")).toBeVisible();
  const order = payments!.orders.at(-1)!;
  const callback = payments!.callback(payments!.payments.at(-1)!);
  const respond = (data: unknown) =>
    page.request.post(origin + "/api/payments/checkout", {
      headers: { Origin: origin },
      data,
    });
  const signed = { quoteId: order.receipt, ...callback };
  expect(
    (await respond({ ...signed, razorpay_signature: "0".repeat(64) })).status(),
  ).toBe(400);
  expect(
    (
      await respond({ ...signed, razorpay_order_id: "order_incorrect" })
    ).status(),
  ).toBe(400);
  expect((await respond(signed)).status()).toBe(204);
  await page.reload();
  await expect(page.getByText("500 CU-hours available")).toBeVisible();
  await billing.click();
  await expect(
    page.getByText("Payment confirmed", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Resume checkout" }),
  ).toHaveCount(0);
  await page.context().clearCookies();
  host.identity.id = "user_other_payer";
  await openConsole(page, origin);
  expect((await respond(signed)).status()).toBe(400);
  await page.goto(origin + "/account");
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
});

test("a raw signed delivery survives a provider outage and replay while forged events fail", async ({
  page,
  consoleApp: { host, origin, payments },
}) => {
  host.identity.id = "user_signed_order";
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.Razorpay = class {open(){}}",
    }),
  );
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  const payment = payments!.capture(payments!.orders.at(-1)!);
  const forged = await page.request.post(origin + "/api/payments/checkout", {
    headers: { Origin: origin },
    data: {
      quoteId: payments!.orders.at(-1)!.receipt,
      ...payments!.callback(payment),
      razorpay_signature: "0".repeat(64),
    },
  });
  expect(forged.status()).toBe(400);
  const url = origin + "/api/payments/webhook";
  const post = async (
    delivery: ReturnType<NonNullable<typeof payments>["event"]>,
  ) =>
    (
      await fetch(url, {
        method: "POST",
        headers: delivery.headers,
        body: delivery.data,
      })
    ).status;
  const event = payments!.event(payment, "payment.captured", "delivery1");
  expect(
    await post(payments!.event(payment, "subscription.authenticated")),
  ).toBe(204);
  expect(await post(payments!.event({ ...payment, amount: 1 }))).toBe(400);
  expect(await post({ ...event, data: event.data + " " })).toBe(401);
  expect(
    await post(
      payments!.event(payment, "payment.captured", "delivery2", "acc_Other"),
    ),
  ).toBe(400);
  payments!.faults.offline = true;
  try {
    expect(await Promise.all([post(event), post(event)])).toEqual([202, 202]);
    expect(
      await post(payments!.event(payment, "payment.failed", "delivery1")),
    ).toBe(409);
    await page.reload();
    await expect(page.getByText("200 CU-hours available")).toBeVisible();
    await billing.click();
  } finally {
    payments!.faults.offline = false;
  }
  await expect(page.getByText("Payment confirmed")).toBeVisible({
    timeout: 20000,
  });
  expect(await post(event)).toBe(202);
  expect(await post(payments!.event(payment))).toBe(202);
  await page.reload();
  await expect(page.getByText("300 CU-hours available")).toBeVisible();
});

test("a failed payment and authorization give no plan until a fresh check confirms capture", async ({
  page,
  consoleApp: { host, origin, payments },
}) => {
  host.identity.id = "user_check_plan";
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.Razorpay = class {open(){}}",
    }),
  );
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  await page.getByText("Billing", { exact: true }).click();
  await page.getByRole("button", { name: "Review quote" }).click();
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("Awaiting payment")).toBeVisible();
  const order = payments!.orders.at(-1)!;
  const payment = payments!.capture(order);
  order.status = "attempted";
  order.amount_due = order.amount;
  order.amount_paid = 0;
  payment.status = "failed";
  payment.captured = false;
  const check = page.getByRole("button", { name: "Check payment" });
  await check.click({ timeout: 5000 });
  await expect(page.getByText("Payment failed")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible();
  payment.status = "authorized";
  const response = await page.request.post(origin + "/api/payments/checkout", {
    headers: { Origin: origin },
    data: { quoteId: order.receipt, ...payments!.callback(payment) },
  });
  expect(response.status()).toBe(204);
  await check.click();
  await expect(
    page.getByText("Waiting for payment confirmation"),
  ).toBeVisible();
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Resume checkout" }),
  ).toHaveCount(0);
  order.status = "paid";
  order.amount_due = 0;
  order.amount_paid = order.amount;
  payment.status = "captured";
  payment.captured = true;
  const event = payments!.event(payment);
  const [delivery] = await Promise.all([
    fetch(origin + "/api/payments/webhook", {
      method: "POST",
      headers: event.headers,
      body: event.data,
    }),
    check.click(),
    page.request.post(origin + "/api/payments/checkout", {
      headers: { Origin: origin },
      data: { quoteId: order.receipt, ...payments!.callback(payment) },
    }),
  ]);
  expect(delivery.status).toBe(202);
  await expect(page.getByText("Payment confirmed")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Starter plan" }),
  ).toBeVisible();
  await expect(page.getByText("Renewal is not set up.")).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Starter plan" }),
  ).toBeVisible();
});

test("losing the create response leaves one checkable Order and a refund retains its history", async ({
  page,
  consoleApp: { host, origin, payments },
}) => {
  host.identity.id = "user_uncertain_response";
  await page.route("https://checkout.razorpay.com/**", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "window.Razorpay = class {open(){}}",
    }),
  );
  await openConsole(page, origin);
  await page.goto(origin + "/account");
  const billing = page.getByText("Billing", { exact: true });
  await billing.click();
  await page.getByLabel("Quote for").selectOption({ label: "100 CU-hours" });
  await page.getByRole("button", { name: "Review quote" }).click();
  payments!.faults.loseCreate = true;
  await page.getByRole("button", { name: "Checkout" }).click();
  await expect(page.getByText("Payment status unknown")).toBeVisible();
  await expect(page.getByRole("button", { name: /checkout/i })).toHaveCount(0);
  await expect(page.getByText("200 CU-hours available")).toBeVisible();
  const order = payments!.orders.at(-1)!;
  const payment = payments!.capture(order);
  const check = page.getByRole("button", { name: "Check payment" });
  await check.click();
  await expect(page.getByText("300 CU-hours available")).toBeVisible();
  await expect(
    page.getByText("Payment confirmed", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/Checkout unavailable/)).toHaveCount(0);
  await page.reload();
  await billing.click();
  await expect(
    page.getByText("Payment confirmed", { exact: true }),
  ).toBeVisible();
  payment.refund_status = "full";
  payment.amount_refunded = payment.amount;
  payment.status = "refunded";
  const refund = payments!.event(payment, "refund.processed");
  const response = await fetch(origin + "/api/payments/webhook", {
    method: "POST",
    headers: refund.headers,
    body: refund.data,
  });
  expect(response.status).toBe(202);
  await expect(async () => {
    await page.reload();
    await billing.click();
    await expect(page.getByText("Refund under review")).toBeVisible({
      timeout: 2000,
    });
  }).toPass({ timeout: 15000 });
  await expect(
    page.getByText("Purchased compute", { exact: true }),
  ).toBeVisible();
  expect(
    payments!.orders.filter((saved) => saved.receipt === order.receipt),
  ).toHaveLength(1);
});
