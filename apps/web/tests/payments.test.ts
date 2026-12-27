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
const { beginRenewal, checkRenewal, schedulePlanChange } =
  await import("../src/services/renewals");

await db.query(`
CREATE TABLE "PaymentClock" (instant timestamptz);
INSERT INTO "PaymentClock" VALUES ('2028-02-15T12:00:00Z');
CREATE FUNCTION clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$ SELECT instant FROM "PaymentClock" $$;
`);

async function at(instant: string) {
  provider.clock.fixed = Math.floor(Date.parse(instant) / 1000);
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
  const { auditHistory } = await import("../src/services/security-audit");
  const history = await run(auditHistory(item.owner, { category: "billing" }));
  assert.deepEqual(
    history.items.map((item) => [item.action, item.actor]),
    [
      ["Payment granted", "Billing worker"],
      ["Payment pending", "Billing worker"],
      ["Checkout requested", "Owner"],
    ],
  );
  const output = JSON.stringify(history);
  assert.equal(output.includes(orders[0]!.id), false);
  assert.equal(output.includes(paymentSettings.checkout.merchantId), false);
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
  charge?: ReturnType<typeof provider.charge>,
) {
  const { acceptPaymentEvent } = await import("../src/services/payment-events");
  const { headers, data } = provider.event(
    payment,
    name,
    undefined,
    undefined,
    charge,
  );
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
  const renewal = await item.account();
  assert.equal(renewal.plan, "Pro");
  assert.equal(renewal.includedCuHours, 8000);
  assert.deepEqual(renewal.collection, {
    state: "provisional",
    deadline: "2028-03-03T00:00:00.000Z",
  });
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

async function buyPlan(
  label: "Starter plan" | "Pro plan",
  owner?: ReturnType<typeof randomUUID>,
) {
  const item = await purchase(label, 0, undefined, owner);
  await item.begin();
  provider.capture(provider.orders.at(-1)!);
  await item.check();
  return item;
}

test("a replacement waits for confirmed cancellation and recovers both lost replies without repeating either request", async () => {
  const before = provider.subscriptions.length;
  const starter = await buyPlan("Starter plan");
  await run(beginRenewal(starter.owner, starter.quote.id));
  const previous = provider.subscriptions.at(-1)!;
  previous.payment_method = "card";
  previous.status = "authenticated";
  const success = structuredClone(previous);
  await run(checkRenewal(starter.owner, starter.quote.id));
  const pro = await buyPlan("Pro plan", starter.owner);
  assert.equal(previous.status, "authenticated");
  assert.equal((await pro.billing()).renewal?.previousState, "authorized");
  const begin = (owner = pro.owner) => run(beginRenewal(owner, pro.quote.id));
  await assert.rejects(begin(randomUUID()));
  provider.faults.loseCancellation = true;
  await Promise.allSettled([begin(), begin(), begin()]);
  assert.equal((await pro.billing()).renewal?.state, "replacing");
  assert.equal(previous.status, "cancelled");
  assert.equal(provider.subscriptions.length, before + 1);
  await assert.rejects(
    run(
      checkRenewal(
        starter.owner,
        starter.quote.id,
        provider.renewalCallback(success),
      ),
    ),
  );
  provider.faults.loseCreate = true;
  await at("2028-02-15T12:01:00Z");
  await Promise.all([run(recoverPayments()), run(recoverPayments())]);
  assert.equal((await pro.billing()).renewal?.state, "unknown");
  const next = provider.subscriptions.at(-1)!;
  assert.equal(next.plan_id, paymentSettings.rateCard.plans.Pro.providerPlanId);
  assert.equal(next.start_at, previous.start_at);
  await notify(success, "subscription.authenticated");
  await at("2028-02-15T12:02:00Z");
  await run(recoverPayments());
  assert.equal((await begin()).subscriptionId, next.id);
  next.status = "authenticated";
  next.payment_method = "card";
  await run(
    checkRenewal(pro.owner, pro.quote.id, provider.renewalCallback(next)),
  );
  await notify(previous, "subscription.cancelled");
  await run(recoverPayments());
  assert.equal((await pro.billing()).renewal?.state, "authorized");
  assert.equal((await pro.billing()).renewal?.previousState, "cancelled");
  assert.equal(provider.subscriptions.length, before + 2);
  assert.deepEqual(
    provider.cancellations.filter((id) => id === previous.id),
    [previous.id],
  );
  assert.equal((await pro.account()).includedCuHours, 4100);
});

async function authorizePlan(item: Awaited<ReturnType<typeof buyPlan>>) {
  await run(beginRenewal(item.owner, item.quote.id));
  const subscription = provider.subscriptions.at(-1)!;
  subscription.payment_method = "card";
  subscription.status = "authenticated";
  await run(checkRenewal(item.owner, item.quote.id));
  return subscription;
}

test("a late first visit records fallback at the original deadline without opening another window", async () => {
  const item = await buyPlan("Starter plan");
  await authorizePlan(item);
  await at("2028-03-03T00:01:00Z");
  const expired = await item.account();
  assert.equal(expired.includedCuHours, 200);
  assert.deepEqual(expired.collection, {
    state: "fallback",
    deadline: "2028-03-03T00:00:00.000Z",
  });
  assert.deepEqual((await item.account()).collection, expired.collection);
});

test("a revoked subscription discovered in a charge read cannot renew between scheduled polls", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-01T00:01:00Z");
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "provisional");
  sub.status = "cancelled";
  await notify(sub, "subscription.charged", provider.charge(sub));
  await run(recoverPayments());
  const result = await item.account();
  assert.equal(result.plan, "Free");
  assert.equal(result.collection?.state, "fallback");
});

test("a source Order dispute during verification fences the pending charge", async (context) => {
  const item = await buyPlan("Starter plan");
  const orderPayment = provider.payments.at(-1)!;
  const sub = await authorizePlan(item);
  await at("2028-03-01T01:00:00Z");
  await run(recoverPayments());
  await notify(sub, "subscription.charged", provider.charge(sub));
  context.after(() => {
    delete provider.faults.beforeReply;
  });
  provider.faults.beforeReply = async () => {
    delete provider.faults.beforeReply;
    await notify(orderPayment, "payment.dispute.created");
  };
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "fallback");
  assert.equal((await item.billing()).renewalCharges[0]?.state, "review");
});

test("a settled month still lets its owner cancel the recurring collector for the next boundary", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  const stale = (await item.billing()).renewal!.cancelKey!;
  await at("2028-03-01T00:01:00Z");
  await notify(sub, "subscription.charged", provider.charge(sub));
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "settled");
  const renewal = (await item.billing()).renewal;
  assert.equal(renewal?.startsAt, "2028-04-01T00:00:00.000Z");
  assert.equal(renewal.cycles, 11);
  assert.ok(renewal.cancelKey);
  await assert.rejects(run(schedulePlanChange(item.owner, stale)));
  await run(schedulePlanChange(item.owner, renewal.cancelKey));
  assert.equal(sub.status, "cancelled");
  assert.equal((await item.account()).plan, "Starter");
  await at("2028-04-01T00:01:00Z");
  assert.equal((await item.account()).plan, "Free");
});

test("a downgrade after renewal starts at the next UTC boundary and only gets Starter grace", async () => {
  const item = await buyPlan("Pro plan");
  const sub = await authorizePlan(item);
  await at("2028-03-01T00:01:00Z");
  await notify(sub, "subscription.charged", provider.charge(sub));
  await run(recoverPayments());
  const offer = (await item.billing()).renewal?.downgrade;
  assert.ok(offer);
  await run(schedulePlanChange(item.owner, offer.key));
  assert.equal(sub.status, "cancelled");
  const next = (await item.billing()).renewal!;
  assert.equal(next.state, "ready");
  await run(beginRenewal(item.owner, next.quoteId));
  const replacement = provider.subscriptions.at(-1)!;
  replacement.status = "authenticated";
  replacement.payment_method = "card";
  await run(checkRenewal(item.owner, next.quoteId));
  assert.equal((await item.account()).plan, "Pro");
  await at("2028-04-01T00:01:00Z");
  const pending = await item.account();
  assert.equal(pending.plan, "Starter");
  assert.equal(pending.collection?.state, "provisional");
  const duplicate = provider.charge(sub);
  provider.invoices.at(-1)!.billing_start = replacement.start_at;
  await notify(sub, "subscription.charged", duplicate);
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "provisional");
  assert.equal(provider.refundRequests.includes(duplicate.id), false);
  await notify(
    replacement,
    "subscription.charged",
    provider.charge(replacement),
  );
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "settled");
  assert.equal((await item.billing()).renewal?.currentPlan, "Starter");
  await run(recoverPayments());
  assert.equal(provider.refundRequests.includes(duplicate.id), true);
});

test("a capture racing the deadline settles the same usage once and a later month needs its own invoice", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-02T23:59:59.999Z");
  const pending = await item.account();
  assert.equal(pending.collection?.state, "provisional");
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=900000000000
     WHERE "ownerId"=$1 AND "monthStart"='2028-03-01'`,
    [item.owner],
  );
  const payment = provider.charge(sub);
  const deliver = () => notify(sub, "subscription.charged", payment);
  await deliver();
  await at("2028-03-03T00:00:00Z");
  const expired = await item.account();
  assert.equal(expired.exhausted, true);
  assert.equal(expired.usedCuHours, 250);
  assert.equal(expired.balance.availableMilliCuMs, 0);
  await Promise.all([
    run(recoverPayments()),
    deliver(),
    item.account(),
    run(recoverPayments()),
  ]);
  await deliver();
  await run(recoverPayments());
  const confirmed = await item.account();
  assert.equal(confirmed.plan, "Starter");
  assert.equal(confirmed.collection?.state, "settled");
  assert.equal(confirmed.includedCuHours, 2000);
  assert.equal(confirmed.usedCuHours, 250);
  assert.equal(confirmed.balance.availableMilliCuMs, 6300000000000);

  await at("2028-04-01T00:00:00Z");
  await deliver();
  await run(recoverPayments());
  const april = await item.account();
  assert.equal(april.collection?.state, "provisional");
  assert.equal(april.usedCuHours, 0);
  assert.equal(april.includedCuHours, 2000);
  await at("2028-05-01T00:00:00Z");
  assert.equal((await item.account()).plan, "Free");
});

test("a signed halt, cancellation or dispute ends grace before the next provider read and keeps valid extensions", async () => {
  for (const loss of [
    "halted",
    "cancelled",
    "revoked",
    "order dispute",
    "renewal dispute",
  ]) {
    const item = await buyPlan("Starter plan");
    const payment = provider.payments.at(-1)!;
    const sub = await authorizePlan(item);
    const pack = await purchase("100 CU-hours", 1, undefined, item.owner);
    await pack.begin();
    provider.capture(provider.orders.at(-1)!);
    await pack.check();
    await at("2028-03-01T12:00:00Z");
    assert.equal((await item.account()).collection?.state, "provisional");
    await db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=900000000000
       WHERE "ownerId"=$1 AND "monthStart"='2028-03-01'`,
      [item.owner],
    );

    if (loss === "order dispute") {
      await notify(payment, "payment.dispute.created");
    } else if (loss === "renewal dispute") {
      const capture = provider.charge(sub);
      await notify(capture, "payment.dispute.created");
      await notify(sub, "subscription.charged", capture);
    } else {
      sub.status = loss;
      await notify(sub, "subscription." + loss);
      await notify(sub, "subscription.activated");
    }
    const limited = await item.account();
    assert.equal(limited.plan, "Free", loss);
    assert.equal(limited.collection?.state, "fallback", loss);
    assert.equal(limited.includedRemainingMilliCuMs, 0);
    assert.equal(limited.usedCuHours, 250);
    assert.equal(limited.balance.availableMilliCuMs, 360000000000);
    assert.equal(limited.extensions[0]?.spentMilliCuMs, 0);
    await run(recoverPayments());
    assert.equal((await item.account()).plan, "Free", loss);
  }
});

test("the worker checks collection without a browser, keeps retries bounded and recovers a missing charge delivery", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-01T00:01:00Z");
  sub.status = "pending";
  await run(recoverPayments());
  assert.equal((await item.account()).collection?.state, "provisional");
  await at("2028-03-01T06:02:00Z");
  sub.status = "halted";
  await run(recoverPayments());
  assert.equal((await item.account()).plan, "Free");

  const other = await buyPlan("Pro plan");
  const active = await authorizePlan(other);
  await at("2028-03-01T00:06:00Z");
  provider.charge(active);
  await run(recoverPayments());
  const balance = await other.account();
  assert.equal(balance.collection?.state, "settled");
  assert.equal(balance.includedCuHours, 8000);
  await at("2028-04-01T00:01:00Z");
  active.payment_method = "upi";
  await run(recoverPayments());
  assert.equal((await other.account()).plan, "Free");
});

test("a crash at renewal commit leaves the grant provisional for one durable retry", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-01T00:01:00Z");
  await item.account();
  const payment = provider.charge(sub);
  await notify(sub, "subscription.charged", payment);
  await db.query(`
    CREATE FUNCTION abort_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Interrupted renewal';
    END $$;
    CREATE CONSTRAINT TRIGGER abort_renewal AFTER UPDATE ON "RenewalCharges"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='captured')
      EXECUTE FUNCTION abort_renewal();
  `);
  try {
    await run(recoverPayments());
    assert.equal((await item.account()).collection?.state, "provisional");
    assert.equal((await item.billing()).renewal, null);
  } finally {
    await db.query('DROP TRIGGER abort_renewal ON "RenewalCharges"');
  }
  await at("2028-03-01T00:01:31Z");
  await run(recoverPayments());
  const recovered = await item.account();
  assert.equal(recovered.collection?.state, "settled");
  assert.equal(recovered.includedCuHours, 2000);
});

test("a delayed March invoice cannot add grace or renew April", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-01T00:01:00Z");
  await item.account();
  const march = provider.charge(sub);
  await at("2028-04-01T00:01:00Z");
  await notify(sub, "subscription.charged", march);
  await run(recoverPayments());
  const current = await item.account();
  assert.equal(current.plan, "Free");
  assert.equal(current.collection, null);
  assert.equal(current.includedCuHours, 200);
  const { rows } = await db.query(
    `
    SELECT "renewalState" FROM "MonthlyComputeGrants"
    WHERE "ownerId"=$1 AND "monthStart"='2028-03-01'
  `,
    [item.owner],
  );
  assert.equal(rows[0]?.renewalState, "settled");
});

test("a pending renewal cannot back a discounted upgrade, and stale offers cannot expand it", async () => {
  const item = await buyPlan("Starter plan");
  await authorizePlan(item);
  const stale = (await item.billing()).offers.find(
    (offer) => offer.label === "Pro plan",
  );
  assert.ok(stale);
  await at("2028-03-01T08:00:00Z");
  await item.account();
  assert.deepEqual(
    (await item.billing()).offers.map((offer) => offer.label),
    ["100 CU-hours", "500 CU-hours", "2,000 CU-hours"],
  );
  await assert.rejects(run(accountQuotes(item.owner, stale)));
  assert.equal((await item.account()).includedCuHours, 2000);
});

test("cleanup enforces the deadline with no Account visit, even when collection is offline", async () => {
  const item = await buyPlan("Starter plan");
  const sub = await authorizePlan(item);
  await at("2028-03-02T23:59:59Z");
  await item.account();
  await at("2028-03-03T00:00:00Z");
  await notify(sub, "subscription.revoked");
  provider.faults.offline = true;
  try {
    const { reconcileExecutions } =
      await import("../src/services/bounded-executions");
    await run(reconcileExecutions("cleanupOnly"));
  } finally {
    provider.faults.offline = false;
  }
  const billing = await item.billing();
  const offer = billing.offers.find(({ label }) => label === "Starter plan");
  assert.ok(offer);
  const { quote } = await run(accountQuotes(item.owner, offer));
  assert.equal(quote?.includedMilliCuMs, 720000000000);
});

test("a halted debit needs real invoice evidence to restore the same grant after an outage", async () => {
  const item = await buyPlan("Starter plan");
  const subscription = await authorizePlan(item);
  await at("2028-03-01T04:00:00Z");
  await item.account();
  subscription.status = "halted";
  await notify(subscription, "subscription.halted");
  await run(recoverPayments());
  assert.equal((await item.account()).plan, "Free");
  subscription.status = "active";
  await notify(subscription, "subscription.activated");
  await run(recoverPayments());
  assert.equal((await item.account()).plan, "Free");
  await notify(
    subscription,
    "subscription.charged",
    provider.charge(subscription),
  );
  await run(recoverPayments());
  const restored = await item.account();
  assert.equal(restored.collection?.state, "settled");
  assert.equal(restored.includedCuHours, 2000);
});

test("cancelling after a paid upgrade stops the actual Starter collector and preserves Pro until March", async () => {
  const starter = await buyPlan("Starter plan");
  const previous = await authorizePlan(starter);
  const pro = await buyPlan("Pro plan", starter.owner);
  const key = (await pro.billing()).renewal?.cancelKey;
  assert.ok(key);
  const cancel = (owner = pro.owner) => run(schedulePlanChange(owner, key));
  await assert.rejects(cancel(randomUUID()));
  assert.equal(previous.status, "authenticated");
  provider.faults.loseCancellation = true;
  await cancel();
  const pending = (await pro.billing()).renewal;
  assert.equal(pending?.plan, "Free");
  assert.equal(pending?.startsAt, "2028-03-01T00:00:00.000Z");
  assert.equal(pending?.state, "replacing");
  await Promise.allSettled([cancel(), cancel()]);
  await at("2028-02-29T23:59:59Z");
  await run(recoverPayments());
  assert.equal(previous.status, "cancelled");
  assert.equal((await pro.billing()).renewal?.state, "cancelled");
  assert.equal((await pro.account()).includedCuHours, 4100);
  await assert.rejects(run(beginRenewal(pro.owner, pro.quote.id)));
  await at("2028-03-01T00:00:00Z");
  assert.equal((await pro.account()).includedCuHours, 200);
  assert.deepEqual(
    provider.cancellations.filter((id) => id === previous.id),
    [previous.id],
  );
});

test("an interrupted cancellation remains due across midnight and never grants March compute", async () => {
  const pro = await buyPlan("Pro plan");
  const sub = await authorizePlan(pro);
  const key = (await pro.billing()).renewal?.cancelKey;
  assert.ok(key);
  await at("2028-02-29T23:59:59Z");
  provider.faults.dropCancellation = true;
  await run(schedulePlanChange(pro.owner, key));
  assert.equal(sub.status, "authenticated");
  await at("2028-03-01T00:00:00Z");
  await assert.rejects(run(schedulePlanChange(pro.owner, key)));
  assert.equal((await pro.account()).includedCuHours, 200);
  assert.equal((await pro.billing()).lastChange?.state, "replacing");
  // Collection can win the race. Stop future cycles on the same mandate.
  sub.status = "active";
  sub.paid_count = 1;
  await at("2028-03-01T00:00:31Z");
  await run(recoverPayments());
  assert.equal(sub.status, "cancelled");
  assert.equal((await pro.billing()).lastChange?.state, "cancelled");
  assert.equal((await pro.account()).includedCuHours, 200);
});

test("a subscription read crossing midnight can stop an already active collector", async (context) => {
  const pro = await buyPlan("Pro plan");
  const sub = await authorizePlan(pro);
  const key = (await pro.billing()).renewal?.cancelKey;
  assert.ok(key);
  await at("2028-02-29T23:59:59Z");
  context.after(() => {
    delete provider.faults.beforeReply;
  });
  // The provider reaches its billing boundary during the request.
  sub.status = "active";
  sub.paid_count = 1;
  provider.faults.beforeReply = async () => {
    delete provider.faults.beforeReply;
    await at("2028-03-01T00:00:00Z");
  };
  await run(schedulePlanChange(pro.owner, key));
  assert.equal(sub.status, "cancelled");
  assert.equal((await pro.billing()).lastChange?.state, "cancelled");
  assert.equal((await pro.account()).includedCuHours, 200);
});

test("a lost Starter create at reset is resolved by lookup without a second Checkout", async () => {
  const pro = await buyPlan("Pro plan");
  const downgrade = (await pro.billing()).renewal?.downgrade;
  assert.ok(downgrade);
  await run(schedulePlanChange(pro.owner, downgrade.key));
  const saved = (await pro.billing()).renewal!;
  assert.equal(saved.state, "ready");
  await at("2028-02-29T23:59:59Z");
  const before = provider.subscriptions.length;
  provider.faults.loseCreate = true;
  await assert.rejects(run(beginRenewal(pro.owner, saved.quoteId)));
  const sub = provider.subscriptions.at(-1)!;
  assert.equal((await pro.billing()).renewal?.state, "unknown");
  sub.status = "expired";
  await at("2028-03-01T00:00:30Z");
  await run(recoverPayments());
  await assert.rejects(run(beginRenewal(pro.owner, saved.quoteId)));
  assert.equal((await pro.billing()).lastChange?.state, "cancelled");
  assert.equal(provider.subscriptions.length, before + 1);
  assert.equal((await pro.account()).includedCuHours, 200);
});

test("a scheduled Starter downgrade needs fresh consent before the first March charge and can be cancelled independently", async () => {
  const pro = await buyPlan("Pro plan");
  const original = await authorizePlan(pro);
  const pack = await purchase("100 CU-hours", 0, undefined, pro.owner);
  await pack.begin();
  provider.capture(provider.orders.at(-1)!);
  await pack.check();
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=14850000000000, "purchasedUsedMilliCuMs"=90000000000 WHERE "ownerId"=$1',
    [pro.owner],
  );
  await db.query(
    'UPDATE "ComputeExtensions" SET "spentMilliCuMs"=90000000000 WHERE "ownerId"=$1',
    [pro.owner],
  );
  const before = provider.subscriptions.length;
  const option = (await pro.billing()).renewal?.downgrade;
  assert.ok(option);
  assert.equal(option.amount, 100001);
  const choose = () => run(schedulePlanChange(pro.owner, option.key));
  await Promise.all([choose(), choose()]);
  assert.equal(original.status, "cancelled");
  const next = (await pro.billing()).renewal;
  assert.equal(next?.state, "ready");
  assert.equal(next.plan, "Starter");
  assert.equal(provider.subscriptions.length, before);
  await assert.rejects(run(beginRenewal(pro.owner, pro.quote.id)));
  const authorize = () => run(beginRenewal(pro.owner, next.quoteId));
  provider.faults.loseCreate = true;
  await Promise.allSettled([authorize(), authorize()]);
  await at("2028-02-15T12:01:00Z");
  await run(recoverPayments());
  const replacement = provider.subscriptions.at(-1)!;
  assert.equal((await authorize()).subscriptionId, replacement.id);
  assert.equal(
    replacement.plan_id,
    paymentSettings.rateCard.plans.Starter.providerPlanId,
  );
  assert.equal(replacement.start_at, Date.parse("2028-03-01T00:00:00Z") / 1000);
  replacement.status = "authenticated";
  replacement.payment_method = "card";
  await run(
    checkRenewal(
      pro.owner,
      next.quoteId,
      provider.renewalCallback(replacement),
    ),
  );
  await choose();
  const saved = (await pro.billing()).renewal;
  assert.equal(saved?.state, "authorized");
  assert.ok(saved.cancelKey);
  assert.equal((await pro.account()).includedCuHours, 4100);
  await run(schedulePlanChange(pro.owner, saved.cancelKey));
  assert.equal(replacement.status, "cancelled");
  assert.equal((await pro.billing()).renewal?.state, "cancelled");
  const balance = await pro.account();
  assert.equal(balance.usedCuHours, 4125);
  assert.equal(balance.purchasedRemainingMilliCuMs, 270000000000);
  assert.equal(provider.subscriptions.length, before + 1);
});

test("UPI needs fresh authorization and a conflicting old mandate blocks resuming the new one without losing spent extensions", async (context) => {
  const methods = paymentSettings.rateCard.methods;
  context.after(() => {
    paymentSettings.rateCard.methods = methods;
  });
  paymentSettings.rateCard.methods = [
    { name: "enabled-upi-autopay", maximumRenewalPaise: 500000 },
  ];
  const starter = await buyPlan("Starter plan");
  const { owner } = starter;
  const setup = await run(beginRenewal(owner, starter.quote.id));
  assert.deepEqual(setup.methods, ["upi"]);
  const old = provider.subscriptions.at(-1)!;
  old.payment_method = "upi";
  old.status = "authenticated";
  await run(checkRenewal(owner, starter.quote.id));
  assert.equal((await starter.billing()).renewal?.state, "authorized");

  const pack = await purchase("100 CU-hours", 0, undefined, owner);
  await pack.begin();
  provider.capture(provider.orders.at(-1)!);
  await pack.check();
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=4050000000000, "purchasedUsedMilliCuMs"=90000000000 WHERE "ownerId"=$1',
    [owner],
  );
  await db.query(
    'UPDATE "ComputeExtensions" SET "spentMilliCuMs"=90000000000 WHERE "ownerId"=$1',
    [owner],
  );
  const pro = await buyPlan("Pro plan", owner);
  await Promise.all([pro.check(), pro.check()]);
  assert.equal((await pro.billing()).renewal?.state, "incomplete");
  const begin = () => run(beginRenewal(owner, pro.quote.id));
  const replacement = await begin();
  assert.notEqual(replacement.subscriptionId, setup.subscriptionId);
  assert.deepEqual(replacement.methods, ["upi"]);
  assert.equal(old.status, "cancelled");
  assert.equal((await pro.billing()).renewal?.state, "pending");
  old.status = "authenticated";
  await assert.rejects(begin());
  assert.equal((await pro.billing()).renewal?.state, "review");
  const balance = await pro.account();
  assert.equal(balance.plan, "Pro");
  assert.equal(balance.usedCuHours, 1125);
  assert.equal(balance.includedCuHours, 4100);
  assert.equal(balance.purchasedRemainingMilliCuMs, 270000000000);
  assert.equal(balance.balance.availableMilliCuMs, 11070000000000);
});

test("a Starter to Pro to Starter change reconciles charges from both retired collectors", async () => {
  const starter = await buyPlan("Starter plan");
  const first = await authorizePlan(starter);
  const pro = await buyPlan("Pro plan", starter.owner);
  const second = await authorizePlan(pro);
  const downgrade = (await pro.billing()).renewal?.downgrade;
  assert.ok(downgrade);
  await run(schedulePlanChange(pro.owner, downgrade.key));
  const scheduled = (await pro.billing()).renewal!;
  await run(beginRenewal(pro.owner, scheduled.quoteId));
  const intended = provider.subscriptions.at(-1)!;
  intended.payment_method = "card";
  intended.status = "authenticated";
  await run(checkRenewal(pro.owner, scheduled.quoteId));
  await at("2028-03-01T00:05:00Z");
  for (const retired of [first, second]) {
    await notify(retired, "subscription.charged", provider.charge(retired));
  }
  await run(recoverPayments());
  assert.deepEqual(
    (await pro.billing()).renewalCharges.map((item) => item.state),
    ["waiting", "waiting"],
  );
  await notify(intended, "subscription.charged", provider.charge(intended));
  await run(recoverPayments());
  await run(recoverPayments());
  const charges = (await pro.billing()).renewalCharges;
  assert.deepEqual(
    charges.map((item) => item.state),
    ["refunding", "refunding"],
  );
  assert.deepEqual(charges.map((item) => item.amount).sort(), [100001, 400002]);
  assert.equal((await pro.account()).includedCuHours, 2000);
  assert.equal((await pro.account()).collection?.state, "settled");
});

test("a conflicting previous collector blocks opening Starter Checkout", async () => {
  const pro = await buyPlan("Pro plan");
  const first = await authorizePlan(pro);
  const downgrade = (await pro.billing()).renewal?.downgrade;
  assert.ok(downgrade);
  await run(schedulePlanChange(pro.owner, downgrade.key));
  const saved = (await pro.billing()).renewal!;
  first.status = "authenticated";
  const count = provider.subscriptions.length;
  await assert.rejects(run(beginRenewal(pro.owner, saved.quoteId)));
  assert.equal(provider.subscriptions.length, count);
  assert.equal((await pro.billing()).renewal?.state, "review");
});

test("duplicate March captures on both mandates reconcile one lost refund and one Pro grant", async () => {
  for (const retiredFirst of [true, false]) {
    const starter = await buyPlan("Starter plan");
    const previous = await authorizePlan(starter);
    const pro = await buyPlan("Pro plan", starter.owner);
    const next = await authorizePlan(pro);
    await at("2028-03-01T00:05:00Z");
    const extra = provider.charge(previous);
    // The worker can also discover the paid invoice before a webhook.
    // Delay the actual second capture when testing the retired one first.
    let intended = retiredFirst ? undefined : provider.charge(next);
    const original = structuredClone(extra);
    const oldEvent = () => notify(previous, "subscription.charged", original);
    const newEvent = () => notify(next, "subscription.charged", intended);
    const first = retiredFirst ? oldEvent : newEvent;
    const second = retiredFirst ? newEvent : oldEvent;
    assert.equal(await first(), 202);
    await run(recoverPayments());
    assert.equal(provider.refundRequests.includes(extra.id), false);
    provider.faults.loseRefund = true;
    intended ??= provider.charge(next);
    await Promise.all([first(), second(), second()]);
    await Promise.all([run(recoverPayments()), run(recoverPayments())]);
    await run(recoverPayments());
    const refund = provider.refunds.find((row) => row.payment_id === extra.id);
    assert.ok(refund);
    assert.equal(refund.amount, 100001);
    await at("2028-03-01T00:06:00Z");
    await run(recoverPayments());
    assert.equal((await pro.billing()).renewalCharges[0]?.state, "refunding");
    refund.status = "processed";
    extra.amount_refunded = extra.amount;
    extra.refund_status = "full";
    extra.status = "refunded";
    await notify(extra, "refund.processed");
    await run(recoverPayments());
    await Promise.all([
      oldEvent(),
      newEvent(),
      notify(extra, "refund.created"),
    ]);
    await run(recoverPayments());
    const charges = (await pro.billing()).renewalCharges;
    assert.deepEqual(
      charges.map(({ state, amount }) => [state, amount]),
      [["refunded", 100001]],
    );
    assert.deepEqual(
      provider.refundRequests.filter((id) =>
        [extra.id, intended.id].includes(id),
      ),
      [extra.id],
    );
    assert.equal((await pro.account()).includedCuHours, 8000);
    assert.equal((await pro.account()).collection?.state, "settled");
    const other = randomUUID();
    await run(accountPlan(other));
    assert.deepEqual((await run(accountQuotes(other))).renewalCharges, []);
  }
});

test("a refund delivery before the charge blocks another refund while provider reads catch up", async () => {
  const pro = await buyPlan("Pro plan");
  const next = await authorizePlan(pro);
  await at("2028-03-01T00:05:00Z");
  const first = provider.charge(next);
  const extra = provider.charge(next);
  await notify(next, "subscription.charged", first);
  await run(recoverPayments());
  await notify(extra, "refund.created");
  await notify(next, "subscription.charged", extra);
  await run(recoverPayments());
  assert.equal((await pro.billing()).renewalCharges[0]?.state, "refunding");
  provider.refunds.push({
    payment_id: extra.id,
    entity: "refund",
    currency: "INR",
    amount: extra.amount,
    id: "rfnd_Existing",
    receipt: "existing",
    status: "processed",
  });
  extra.amount_refunded = extra.amount;
  extra.refund_status = "full";
  extra.status = "refunded";
  await at("2028-03-01T00:06:00Z");
  await run(recoverPayments());
  assert.equal((await pro.billing()).renewalCharges[0]?.state, "refunded");
  assert.equal(provider.refundRequests.includes(extra.id), false);
  const disputed = provider.charge(next);
  await notify(disputed, "payment.dispute.created");
  await notify(next, "subscription.charged", disputed);
  await run(recoverPayments());
  assert.ok(
    (await pro.billing()).renewalCharges.some(
      ({ state }) => state === "review",
    ),
  );
  assert.equal(provider.refundRequests.includes(disputed.id), false);
});

test("an unbound older create holds the handoff and cancellation retries only after a fresh match", async (context) => {
  const methods = paymentSettings.rateCard.methods;
  context.after(() => {
    paymentSettings.rateCard.methods = methods;
  });
  paymentSettings.rateCard.methods = [
    { name: "enabled-upi-autopay", maximumRenewalPaise: 500000 },
  ];
  const starter = await buyPlan("Starter plan");
  provider.faults.loseCreate = true;
  await assert.rejects(run(beginRenewal(starter.owner, starter.quote.id)));
  const old = provider.subscriptions.pop()!;
  old.status = "authenticated";
  old.payment_method = "upi";
  const before = provider.subscriptions.length;
  const pro = await buyPlan("Pro plan", starter.owner);
  const begin = () => run(beginRenewal(pro.owner, pro.quote.id));
  const check = () => run(checkRenewal(pro.owner, pro.quote.id));
  await assert.rejects(begin());
  assert.equal((await pro.billing()).renewal?.state, "replacing");
  assert.equal(provider.subscriptions.length, before);
  provider.subscriptions.push(old);
  provider.faults.dropCancellation = true;
  await assert.rejects(check());
  await Promise.allSettled([check(), check(), begin()]);
  assert.equal(old.status, "authenticated");
  assert.equal(provider.cancellations.filter((id) => id === old.id).length, 1);
  assert.equal(provider.subscriptions.length, before + 1);
  await at("2028-02-15T12:01:00Z");
  await Promise.allSettled([check(), check(), run(recoverPayments())]);
  assert.equal(old.status, "cancelled");
  assert.equal(provider.cancellations.filter((id) => id === old.id).length, 2);
  assert.equal(provider.subscriptions.length, before + 2);
  const next = provider.subscriptions.at(-1)!;
  assert.equal((await begin()).subscriptionId, next.id);
  next.payment_method = "upi";
  next.status = "authenticated";
  await notify(next, "subscription.authenticated");
  await run(recoverPayments());
  assert.equal((await pro.billing()).renewal?.state, "authorized");
});

test("a disputed collection cannot justify refunding the other charge while a provider read is down", async () => {
  const starter = await buyPlan("Starter plan");
  const old = await authorizePlan(starter);
  const pro = await buyPlan("Pro plan", starter.owner);
  const current = await authorizePlan(pro);
  await at("2028-03-01T00:05:00Z");
  const intended = provider.charge(current);
  const extra = provider.charge(old);
  await notify(current, "subscription.charged", intended);
  await run(recoverPayments());
  provider.faults.unavailablePayment = intended.id;
  try {
    await notify(intended, "payment.dispute.created");
    await notify(old, "subscription.charged", extra);
    await run(recoverPayments());
    assert.equal(provider.refundRequests.includes(extra.id), false);
  } finally {
    delete provider.faults.unavailablePayment;
  }
  await at("2028-03-01T00:06:00Z");
  await run(recoverPayments());
  assert.equal(provider.refundRequests.includes(extra.id), false);
  assert.ok(
    (await pro.billing()).renewalCharges.some(
      ({ state }) => state === "review",
    ),
  );
});

test("a conflicting original mandate or invoice cannot trigger an automatic refund", async () => {
  const starter = await buyPlan("Starter plan");
  const previous = await authorizePlan(starter);
  const pro = await buyPlan("Pro plan", starter.owner);
  const next = await authorizePlan(pro);
  await at("2028-03-01T00:05:00Z");
  await notify(next, "subscription.charged", provider.charge(next));
  await run(recoverPayments());
  const invalidInvoice = provider.charge(next);
  provider.invoices.at(-1)!.amount_paid -= 1;
  await notify(next, "subscription.charged", invalidInvoice);
  const invalidMandate = provider.charge(previous);
  previous.created_at = previous.start_at;
  await notify(previous, "subscription.charged", invalidMandate);
  await run(recoverPayments());
  const { renewalCharges } = await pro.billing();
  assert.deepEqual(
    renewalCharges.map(({ state }) => state),
    ["review", "review"],
  );
  assert.equal(provider.refundRequests.includes(invalidMandate.id), false);
  assert.equal(provider.refundRequests.includes(invalidInvoice.id), false);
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

test(
  "a disconnected payment webhook releases an incomplete body without accepting it",
  { timeout: 5000 },
  async () => {
    const { acceptPaymentEvent } =
      await import("../src/services/payment-events");
    const controller = new AbortController();
    let released = false;
    const body = new ReadableStream<Uint8Array>({
      pull() {
        controller.abort();
      },
      cancel() {
        released = true;
      },
    });
    const init = {
      method: "POST",
      body,
      signal: controller.signal,
      duplex: "half",
    };
    const request = new Request("http://localhost/api/payments/webhook", init);
    assert.equal(await run(acceptPaymentEvent(request)), 400);
    assert.equal(released, true);
    assert.equal(body.locked, false);
  },
);
