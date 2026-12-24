import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import * as Effect from "effect/Effect";
import { Client } from "pg";
import { razorpayFixture } from "../test/console/razorpay";

const connection = process.env.AUTH_TEST_DATABASE_URL;
assert.ok(
  connection &&
    new URL(connection).searchParams
      .get("options")
      ?.startsWith("-c search_path=auth_test_"),
);
const provider = await razorpayFixture();
const paymentSettings = provider.settings;

Object.assign(process.env, {
  ...provider.env,
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  DEV_DATABASE_URL: connection + ",pg_catalog",
  PROD_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
});
const db = new Client({ connectionString: process.env.DEV_DATABASE_URL });
await db.connect();

after(async () => {
  await provider.close();
  await db.end();
});

const { accountPlan } = await import("../src/services/account");
const { accountQuotes, BillingSettings } =
  await import("../src/services/account-quotes");
const { CarryForwardMonths } =
  await import("../src/services/compute-purchases");
const { beginCheckout, checkPayment, recoverPayments } =
  await import("../src/services/payments");
const { beginRenewal, checkRenewal } = await import("../src/services/renewals");

await db.query(`
CREATE TABLE "PaymentClock" (instant timestamptz);
INSERT INTO "PaymentClock" VALUES ('2028-02-15T12:00:00Z');
CREATE FUNCTION clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT instant FROM "PaymentClock" $$;
`);

async function at(instant: string) {
  provider.clock.fixed = Date.parse(instant) / 1000;
  await db.query('UPDATE "PaymentClock" SET instant=$1', [instant]);
}

function run<A, E>(
  effect: Effect.Effect<A, E>,
  months = 0,
  settings: unknown = paymentSettings,
) {
  return Effect.runPromise(
    effect.pipe(
      Effect.provideService(BillingSettings, settings),
      Effect.provideService(CarryForwardMonths, months),
    ),
  );
}

async function purchase(
  label = "100 CU-hours",
  months = 0,
  instant = "2028-02-15T12:00:00Z",
  owner = randomUUID(),
) {
  await at(instant);
  const account = () => run(accountPlan(owner));
  const billing = () => run(accountQuotes(owner), months);
  await account();
  const offer = (await billing()).offers.find((item) => item.label === label);
  assert.ok(offer);
  const { quote } = await run(accountQuotes(owner, offer), months);
  assert.ok(quote);
  const begin = () => run(beginCheckout(owner, quote.id), months);
  const check = () => run(checkPayment(owner, quote.id));
  return { owner, quote, begin, check, account, billing };
}

test("a loopback payment adapter is available only in test mode with a valid port", async () => {
  const owner = randomUUID();
  await run(accountPlan(owner));
  const billing = (checkout: unknown) =>
    run(accountQuotes(owner), 0, { ...paymentSettings, checkout });
  const { checkout } = paymentSettings;
  assert.equal((await billing(checkout)).checkoutReason, "");
  for (const invalid of [
    { ...checkout, mode: "live" },
    { ...checkout, loopbackPort: 0 },
    { ...checkout, loopbackPort: 65536 },
    { ...checkout, loopbackPort: 1.5 },
  ]) {
    assert.notEqual((await billing(invalid)).checkoutReason, "");
  }
});

test("parallel capture checks restore an exhausted balance once on the original extension terms", async () => {
  const item = await purchase("100 CU-hours", 1);
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [item.owner],
  );
  await Promise.allSettled([item.begin(), item.begin(), item.begin()]);
  const orders = provider.orders.filter(
    (order) => order.receipt === item.quote.id,
  );
  assert.equal(orders.length, 1);
  assert.equal((await item.account()).exhausted, true);
  provider.capture(orders[0]!);
  await Promise.all([item.check(), item.check(), item.check()]);
  const balance = await item.account();
  assert.equal((await item.billing()).payment?.state, "granted");
  assert.equal(balance.exhausted, false);
  assert.equal(balance.usedCuHours, 200);
  assert.equal(balance.balance.availableMilliCuMs, 360_000_000_000);
  assert.equal(balance.extensions.length, 1);
  assert.equal(balance.extensions[0]?.expiresAt, "2028-04-01T00:00:00.000Z");
  await assert.rejects(item.begin());
});

test("two competing plan captures buy one prorated upgrade without a future renewal", async () => {
  const first = await purchase("Starter plan");
  await first.begin();
  const second = await purchase(
    "Pro plan",
    0,
    "2028-02-15T12:00:00Z",
    first.owner,
  );
  await second.begin();
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000 WHERE "ownerId"=$1',
    [first.owner],
  );
  provider.capture(provider.orders.at(-2)!);
  provider.capture(provider.orders.at(-1)!);
  const results = await Promise.all([first.check(), second.check()]);
  assert.deepEqual([...results].sort(), ["granted", "review"]);
  const paid = await first.account();
  assert.equal(paid.usedCuHours, 50);
  assert.equal(paid.includedCuHours, results[0] === "granted" ? 1100 : 4100);
  await at("2028-03-01T00:00:00Z");
  await first.check();
  const reset = await first.account();
  assert.equal(reset.plan, "Free");
  assert.equal(reset.includedCuHours, 200);
});

test("a lost create response is recovered by receipt, without another Order or a customer session", async () => {
  const item = await purchase();
  provider.faults.loseCreate = true;
  await assert.rejects(item.begin());
  await assert.rejects(item.begin());
  assert.equal((await item.billing()).payment?.state, "unknown");
  const [order] = provider.orders.filter(
    (order) => order.receipt === item.quote.id,
  );
  assert.ok(order);
  provider.capture(order);
  await at("2028-02-15T12:01:00Z");
  await Promise.all([run(recoverPayments()), run(recoverPayments())]);
  assert.equal((await item.billing()).payment?.state, "granted");
  assert.equal((await item.account()).extensions.length, 1);
  assert.equal(
    provider.orders.filter((order) => order.receipt === item.quote.id).length,
    1,
  );
});

async function notify(
  payment:
    | ReturnType<typeof provider.capture>
    | (typeof provider.subscriptions)[number],
  name: string,
) {
  const { acceptPaymentEvent } = await import("../src/services/payment-events");
  const { headers, data } = provider.event(payment, name);
  const request = new Request("http://localhost/api/payments/webhook", {
    method: "POST",
    headers,
    body: data,
  });
  return run(acceptPaymentEvent(request));
}

test("a dispute arriving before capture blocks credit, and a later refund cannot grant again or erase consumption", async () => {
  const disputed = await purchase();
  await disputed.begin();
  const first = provider.capture(provider.orders.at(-1)!);
  assert.equal(await notify(first, "payment.dispute.created"), 202);
  await Promise.all([notify(first, "payment.captured"), disputed.check()]);
  await run(recoverPayments());
  assert.equal((await disputed.billing()).payment?.state, "disputed");
  assert.equal((await disputed.account()).extensions.length, 0);

  const refunded = await purchase();
  await refunded.begin();
  const second = provider.capture(provider.orders.at(-1)!);
  await refunded.check();
  second.status = "refunded";
  second.amount_refunded = second.amount;
  second.refund_status = "full";
  assert.equal(await notify(second, "refund.processed"), 202);
  await run(recoverPayments());
  assert.equal((await refunded.billing()).payment?.state, "refunded");
  await notify(
    { ...second, status: "captured", amount_refunded: 0, refund_status: null },
    "payment.captured",
  );
  await refunded.check();
  assert.equal((await refunded.billing()).payment?.state, "refunded");
  assert.equal((await refunded.account()).extensions.length, 1);
});

test("a foreign, late, wrong-mode, incorrectly priced or duplicate capture goes to review without a grant", async () => {
  const previous = await purchase();
  await previous.begin();
  const spent = provider.capture(provider.orders.at(-1)!);
  await previous.check();
  for (const fault of [
    "binding",
    "receipt",
    "mode",
    "currency",
    "amount",
    "captured",
    "timestamp",
    "order",
    "late",
    "plural",
    "reused",
    "partial",
  ]) {
    const item = await purchase();
    await item.begin();
    const order = provider.orders.at(-1)!;
    const payment = provider.capture(order);
    if (fault === "binding") order.notes.binding = "another";
    if (fault === "receipt") order.receipt = randomUUID();
    if (fault === "mode") order.notes.mode = "live";
    if (fault === "currency") payment.currency = "USD";
    if (fault === "amount") payment.amount += 1;
    if (fault === "captured") payment.captured = false;
    if (fault === "timestamp") payment.created_at -= 60;
    if (fault === "order") order.amount_paid -= 1;
    if (fault === "late") await at(item.quote.expiresAt);
    if (fault === "plural") provider.capture(order);
    if (fault === "reused") payment.id = spent.id;
    if (fault === "partial") {
      payment.refund_status = "partial";
      payment.amount_refunded = 1;
    }
    await item.check();
    assert.equal(
      (await item.billing()).payment?.state,
      fault === "partial" ? "refunded" : "review",
      fault,
    );
    assert.equal((await item.account()).extensions.length, 0, fault);
  }
});

test("a second charge reported after fulfillment requires review and retains the original allowance", async () => {
  const item = await purchase();
  await item.begin();
  const order = provider.orders.at(-1)!;
  provider.capture(order);
  await item.check();
  const duplicate = provider.capture(order);
  await notify(duplicate, "payment.captured");
  await run(recoverPayments());
  assert.equal((await item.billing()).payment?.state, "review");
  assert.equal((await item.account()).extensions.length, 1);
});

test("checkout rejects a stale or zero quote, a different owner, or a changed merchant before collecting", async () => {
  const empty = await purchase("Starter plan", 0, "2028-02-29T23:59:59Z");
  assert.equal(empty.quote.immediatePaise, 0);
  await assert.rejects(empty.begin(), { _tag: "PaymentRejected" });
  const item = await purchase();
  const begin = beginCheckout(item.owner, item.quote.id);
  await assert.rejects(run(beginCheckout(randomUUID(), item.quote.id)));
  await assert.rejects(run(begin, 0, { ...paymentSettings, checkout: null }), {
    _tag: "PaymentRejected",
  });
  await assert.rejects(
    run(begin, 0, { ...paymentSettings, merchantApproved: false }),
    { _tag: "PaymentRejected" },
  );
  const changed = structuredClone(paymentSettings);
  changed.rateCard.version = "replaced";
  await assert.rejects(run(begin, 0, changed), { _tag: "PaymentRejected" });
  const other = structuredClone(paymentSettings);
  other.checkout.merchantId = "acc_Foreign";
  await assert.rejects(run(begin, 0, other), { _tag: "PaymentRejected" });
  await at(item.quote.expiresAt);
  await assert.rejects(item.begin(), { _tag: "PaymentRejected" });
  assert.equal(
    provider.orders.some(
      (order) =>
        order.receipt === item.quote.id || order.receipt === empty.quote.id,
    ),
    false,
  );
});

test("interruption at grant commit rolls back both records and the durable delivery recovers once", async () => {
  const item = await purchase();
  await item.begin();
  const payment = provider.capture(provider.orders.at(-1)!);
  await db.query(`
    CREATE FUNCTION abort_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Interrupted settlement';
    END $$;
    CREATE CONSTRAINT TRIGGER abort_settlement AFTER UPDATE ON "PaymentOrders"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='granted')
      EXECUTE FUNCTION abort_settlement();
  `);
  try {
    assert.equal(await notify(payment, "payment.captured"), 202);
    await assert.rejects(item.check(), { _tag: "PaymentUnavailable" });
    assert.equal((await item.billing()).payment?.state, "pending");
    assert.equal((await item.account()).extensions.length, 0);
  } finally {
    await db.query('DROP TRIGGER abort_settlement ON "PaymentOrders"');
  }
  await run(recoverPayments());
  assert.equal((await item.billing()).payment?.state, "granted");
  await item.check();
  assert.equal((await item.account()).extensions.length, 1);
});

test("an explicit payment mode conflict and an out-of-order charge at the UTC boundary stay under review", async () => {
  const item = await purchase();
  await item.begin();
  const payment = provider.capture(provider.orders.at(-1)!);
  Object.assign(payment, { mode: "live" });
  assert.equal(await notify(payment, "payment.captured"), 400);
  assert.equal(await item.check(), "review");
  assert.equal((await item.account()).extensions.length, 0);
  const late = await purchase("500 CU-hours", 1, "2028-02-29T23:59:59Z");
  await late.begin();
  const capture = provider.capture(provider.orders.at(-1)!);
  await at("2028-03-01T00:00:00Z");
  await notify(capture, "order.paid");
  await run(recoverPayments());
  assert.equal((await late.billing()).payment?.state, "review");
  assert.equal((await late.account()).extensions.length, 0);
});

test("a signed refund with no Order in the payload finds the saved payment even after another purchase", async () => {
  const item = await purchase();
  await item.begin();
  const first = provider.capture(provider.orders.at(-1)!);
  await item.check();
  const next = await purchase(
    "500 CU-hours",
    0,
    "2028-02-15T12:01:00Z",
    item.owner,
  );
  await next.begin();
  first.refund_status = "full";
  first.amount_refunded = first.amount;
  first.status = "refunded";
  const eventPayment = structuredClone(first);
  Object.assign(eventPayment, { order_id: null });
  assert.equal(await notify(eventPayment, "refund.processed"), 202);
  await run(recoverPayments());
  const summary = await item.billing();
  assert.equal(summary.payment?.state, "pending");
  assert.equal(summary.previousPayments[0]?.state, "refunded");
  assert.equal((await item.account()).extensions.length, 1);
});

test("a capture racing an older Order response waits for consistent evidence", async () => {
  const item = await purchase();
  await item.begin();
  const order = provider.orders.at(-1)!;
  provider.capture(order);
  order.status = "attempted";
  order.amount_due = order.amount;
  order.amount_paid = 0;
  await item.check();
  assert.equal((await item.account()).extensions.length, 0);
  order.status = "paid";
  order.amount_due = 0;
  order.amount_paid = order.amount;
  await item.check();
  assert.equal((await item.account()).extensions.length, 1);
});

test("the console cannot open a valid-looking Order whose reply arrived after quote expiry", async () => {
  const item = await purchase();
  provider.faults.beforeReply = () => at(item.quote.expiresAt);
  try {
    await assert.rejects(item.begin(), { _tag: "PaymentRejected" });
  } finally {
    delete provider.faults.beforeReply;
  }
  assert.equal((await item.billing()).payment?.state, "expired");
  assert.equal((await item.account()).extensions.length, 0);
});

test("a lost request with no matching receipt becomes a review at expiry without retrying collection", async () => {
  const item = await purchase();
  provider.faults.offline = true;
  try {
    await assert.rejects(item.begin(), { _tag: "PaymentUnavailable" });
  } finally {
    provider.faults.offline = false;
  }
  await item.check();
  assert.equal((await item.billing()).payment?.state, "unknown");
  await at(item.quote.expiresAt);
  await run(recoverPayments());
  assert.equal((await item.billing()).payment?.state, "review");
  await assert.rejects(item.begin());
  assert.equal(
    provider.orders.filter((order) => order.receipt === item.quote.id).length,
    0,
  );
});

test("crossing midnight between the owner lock and grant opening cannot fund another paid month", async () => {
  const item = await purchase("Starter plan");
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  await db.query(`
    CREATE SEQUENCE boundary_read;
    CREATE OR REPLACE FUNCTION clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
      SELECT CASE WHEN nextval('boundary_read')=1 THEN '2028-02-29T23:59:59.999Z'::timestamptz
        ELSE '2028-03-01T00:00:00Z'::timestamptz END
    $$;
  `);
  try {
    await item.account();
    const next = await item.account();
    assert.equal(next.monthStart, "2028-03-01");
    assert.equal(next.plan, "Free");
    assert.equal(next.includedCuHours, 200);
  } finally {
    await db.query(`CREATE OR REPLACE FUNCTION clock_timestamp() RETURNS timestamptz
      LANGUAGE sql VOLATILE AS $$ SELECT instant FROM "PaymentClock" $$`);
  }
});

test("competing consent requests can open only one subscription for the paid owner and UTC boundary", async () => {
  const before = provider.subscriptions.length;
  const item = await purchase("Starter plan");
  await item.begin();
  const order = provider.orders.at(-1)!;
  const begin = (owner = item.owner) => run(beginRenewal(owner, item.quote.id));
  await assert.rejects(begin());
  provider.capture(order);
  await item.check();
  await assert.rejects(begin(randomUUID()));
  const outcomes = await Promise.allSettled([begin(), begin(), begin()]);
  assert.ok(outcomes.some((result) => result.status === "fulfilled"));
  const resumed = await begin();
  assert.equal(provider.subscriptions.length, before + 1);
  const subscription = provider.subscriptions.at(-1)!;
  assert.equal(resumed.subscriptionId, subscription.id);
  assert.deepEqual(resumed.methods, ["card"]);
  assert.equal(
    subscription.plan_id,
    paymentSettings.rateCard.plans.Starter.providerPlanId,
  );
  assert.equal(subscription.quantity, 1);
  assert.equal(subscription.total_count, 12);
  assert.equal(
    subscription.start_at,
    Date.parse("2028-03-01T00:00:00Z") / 1000,
  );
  assert.equal(subscription.expire_by, subscription.start_at);
  assert.equal(subscription.customer_notify, false);
  assert.equal((await item.billing()).renewal?.state, "pending");
  assert.equal((await item.account()).includedCuHours, 1100);
});

test("a lost subscription response is recovered after restart without a second mandate or a second grant", async () => {
  const item = await purchase("Pro plan");
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  const before = provider.subscriptions.length;
  provider.faults.loseCreate = true;
  const begin = () => run(beginRenewal(item.owner, item.quote.id));
  await assert.rejects(begin());
  await assert.rejects(begin());
  assert.equal((await item.billing()).renewal?.state, "unknown");
  const subscription = provider.subscriptions.at(-1)!;
  await at("2028-02-15T12:01:00Z");
  await Promise.all([run(recoverPayments()), run(recoverPayments())]);
  assert.equal((await item.billing()).renewal?.state, "pending");
  assert.equal((await begin()).subscriptionId, subscription.id);
  subscription.status = "authenticated";
  subscription.payment_method = "card";
  await at("2028-02-15T12:02:00Z");
  await run(recoverPayments());
  assert.equal((await item.billing()).renewal?.state, "authorized");
  await assert.rejects(begin());
  assert.equal(provider.subscriptions.length, before + 1);
  assert.equal((await item.account()).includedCuHours, 4100);
  await at("2028-03-01T00:00:00Z");
  await assert.rejects(begin());
  assert.equal((await item.account()).plan, "Free");
  assert.equal((await item.billing()).renewal, null);
});

test("a signed cancellation fences in-flight authorization and delayed success never revives collection", async () => {
  const item = await purchase("Starter plan");
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  await run(beginRenewal(item.owner, item.quote.id));
  const subscription = provider.subscriptions.at(-1)!;
  subscription.status = "authenticated";
  subscription.payment_method = "card";
  const success = structuredClone(subscription);
  let suspend!: () => void;
  let resume!: () => void;
  const delayed = new Promise<void>((resolve) => {
    suspend = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  provider.faults.beforeReply = async () => {
    suspend();
    await paused;
  };
  const check = () => run(checkRenewal(item.owner, item.quote.id));
  const inflight = check();
  await delayed;
  try {
    subscription.status = "cancelled";
    assert.equal(await notify(subscription, "subscription.cancelled"), 202);
  } finally {
    delete provider.faults.beforeReply;
    resume();
    await inflight;
  }
  assert.notEqual((await item.billing()).renewal?.state, "authorized");
  await run(recoverPayments());
  assert.equal((await item.billing()).renewal?.state, "cancelled");
  await notify(success, "subscription.authenticated");
  await run(recoverPayments());
  assert.equal((await item.billing()).renewal?.state, "cancelled");
  await assert.rejects(run(beginRenewal(item.owner, item.quote.id)));
  assert.equal((await item.account()).includedCuHours, 1100);
});

test("a mismatched price, merchant or method cannot authorize the paid owner, even after buying an extension", async () => {
  const item = await purchase("Starter plan");
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  const pack = await purchase(
    "100 CU-hours",
    0,
    "2028-02-15T12:16:00Z",
    item.owner,
  );
  await pack.begin();
  provider.capture(provider.orders.at(-1)!);
  await pack.check();
  assert.equal((await pack.billing()).renewal?.quoteId, item.quote.id);
  const before = provider.subscriptions.length;
  await assert.rejects(run(beginRenewal(pack.owner, pack.quote.id)));
  const begin = (settings = paymentSettings) =>
    run(beginRenewal(item.owner, item.quote.id), 0, settings);
  const changed = structuredClone(paymentSettings);
  changed.rateCard.methods[0]!.maximumRenewalPaise = 100000;
  await assert.rejects(begin(changed));
  const plan = provider.plans[0]!;
  const original = structuredClone(plan);
  try {
    for (const fault of [
      { item: { amount: 100000, currency: "INR" } },
      { item: { amount: 100001, currency: "USD" } },
      { period: "weekly" },
      { interval: 2 },
      { account_id: "acc_Other" },
      { mode: "live" },
    ]) {
      provider.plans[0] = { ...original, ...fault };
      await assert.rejects(begin());
    }
  } finally {
    provider.plans[0] = original;
  }
  assert.equal(provider.subscriptions.length, before);
  await begin();
  const sub = provider.subscriptions.at(-1)!;
  sub.status = "authenticated";
  sub.payment_method = "upi";
  await run(checkRenewal(item.owner, item.quote.id));
  assert.equal((await item.billing()).renewal?.state, "review");
  await assert.rejects(begin());
  assert.equal((await pack.account()).extensions.length, 1);
  assert.equal((await pack.account()).includedCuHours, 1100);
});

test("renewal evidence must match the fixed future plan without add-ons, other charges or a conflicting collector", async () => {
  for (const fault of [
    "binding",
    "mode",
    "start",
    "plan",
    "quantity",
    "cycles",
    "addon",
    "charge",
    "duplicate",
  ]) {
    const item = await purchase("Starter plan");
    await item.begin();
    provider.capture(provider.orders.at(-1)!);
    await item.check();
    const begin = () => run(beginRenewal(item.owner, item.quote.id));
    provider.faults.loseCreate = true;
    await assert.rejects(begin());
    const sub = provider.subscriptions.at(-1)!;
    sub.status = "authenticated";
    sub.payment_method = "card";
    if (fault === "binding") sub.notes.binding = "wrong";
    if (fault === "mode") sub.notes.mode = "live";
    if (fault === "start") sub.start_at += 86400;
    if (fault === "plan")
      sub.plan_id = paymentSettings.rateCard.plans.Pro.providerPlanId;
    if (fault === "quantity") sub.quantity = 2;
    if (fault === "cycles") sub.total_count = 36;
    if (fault === "addon") Object.assign(sub, { addons: [{ amount: 50000 }] });
    if (fault === "charge") Object.assign(sub, { paid_count: 1 });
    if (fault === "duplicate")
      provider.subscriptions.push({ ...sub, id: "sub_conflicting" });
    await run(checkRenewal(item.owner, item.quote.id));
    const expected =
      fault === "binding" || fault === "plan" ? "unknown" : "review";
    assert.equal((await item.billing()).renewal?.state, expected, fault);
    await assert.rejects(begin());
    assert.equal((await item.account()).includedCuHours, 1100);
  }
});

test("a create response alone cannot establish authorization for a new subscription", async () => {
  const item = await purchase("Starter plan");
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  provider.faults.unexpectedAuthorization = true;
  try {
    await assert.rejects(run(beginRenewal(item.owner, item.quote.id)));
  } finally {
    delete provider.faults.unexpectedAuthorization;
  }
  assert.equal((await item.billing()).renewal?.state, "review");
  assert.equal((await item.account()).includedCuHours, 1100);
});
