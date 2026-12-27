import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import * as Effect from "effect/Effect";
import { Client } from "pg";
import { quotePrices } from "../test/console/quote-prices";

const connection = process.env.AUTH_TEST_DATABASE_URL;
assert.ok(
  connection &&
    new URL(connection).searchParams
      .get("options")
      ?.startsWith("-c search_path=auth_test_"),
);
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  DEV_DATABASE_URL: connection + ",pg_catalog",
  PROD_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
});
const db = new Client({ connectionString: process.env.DEV_DATABASE_URL });
await db.connect();
after(() => db.end());

const { accountQuotes, BillingSettings } =
  await import("../src/services/account-quotes");
const { accountPlan } = await import("../src/services/account");
const { applyVerifiedComputeUpgrade, CarryForwardMonths } =
  await import("../src/services/compute-purchases");

// The test runner creates a private schema for each run.
await db.query(`
  CREATE TABLE "QuoteClock" (instant timestamptz);
  INSERT INTO "QuoteClock" VALUES ('2028-01-01T00:00:00Z');
  CREATE FUNCTION clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT instant FROM "QuoteClock" $$;
`);

async function account(instant: string) {
  await db.query('UPDATE "QuoteClock" SET instant=$1', [instant]);
  const owner = randomUUID();
  const read = () => Effect.runPromise(accountPlan(owner));
  const { monthStart } = await read();
  const review = (
    selection?: { offerKey: string },
    settings: unknown = quotePrices,
    carryForwardMonths = 0,
  ) =>
    Effect.runPromise(
      accountQuotes(owner, selection).pipe(
        Effect.provideService(BillingSettings, settings),
        Effect.provideService(CarryForwardMonths, carryForwardMonths),
      ),
    );
  return { owner, read, review, monthStart };
}

test("a new price version withdraws the saved offer and requires a fresh quote", async () => {
  const { review } = await account("2028-01-31T23:59:59.900Z");
  const [selection] = (await review()).offers;
  assert.ok(selection);
  const { quote } = await review(selection);
  assert.ok(quote);
  assert.equal(quote.remainingSeconds, 1);
  assert.equal(quote.expiresAt, "2028-02-01T00:00:00.000Z");
  const revised = structuredClone(quotePrices);
  revised.rateCard.version = "fixture-v2";
  await assert.rejects(review(selection, revised), { _tag: "OfferChanged" });
  const fresh = await review(undefined, revised);
  assert.equal(fresh.quote, null);
  assert.equal(fresh.stale, true);
});

test("INR prices and enabled methods must be unambiguous and respect both renewal ceilings", async () => {
  const { review } = await account("2027-02-01T00:00:00Z");
  const { rateCard } = quotePrices;
  const invalid = [
    { currency: "USD" },
    { version: "" },
    {
      plans: {
        ...rateCard.plans,
        Starter: { ...rateCard.plans.Starter, monthlyPaise: 0.5 },
      },
    },
    { extensionPaise: { ...rateCard.extensionPaise, 100: 0 } },
    {
      plans: {
        ...rateCard.plans,
        Pro: { ...rateCard.plans.Pro, providerPlanId: " " },
      },
    },
    { methods: [{ name: "unapproved", maximumRenewalPaise: 800000 }] },
    {
      methods: [
        ...rateCard.methods,
        { name: "enabled-cards", maximumRenewalPaise: 1 },
      ],
    },
    { plans: { ...rateCard.plans, Pro: rateCard.plans.Starter } },
  ];
  for (const change of invalid) {
    const result = await review(undefined, {
      merchantApproved: true,
      rateCard: { ...rateCard, ...change },
    });
    assert.deepEqual(result.offers, []);
    assert.match(result.checkoutReason, /INR prices/);
  }
  const priced = structuredClone(quotePrices);
  priced.rateCard.methods = [
    { name: "enabled-upi-autopay", maximumRenewalPaise: 100000 },
    { name: "enabled-cards", maximumRenewalPaise: 100001 },
  ];
  const limited = await review(undefined, priced);
  assert.deepEqual(
    limited.offers.map((item) => item.label),
    ["Starter plan", "100 CU-hours", "500 CU-hours", "2,000 CU-hours"],
  );
  const { quote } = await review(limited.offers[0], priced);
  assert.ok(quote?.purchase.kind === "plan");
  assert.deepEqual(quote.purchase.methods, ["enabled-cards"]);
  assert.equal(quote.periodSeconds, 2419200);
  assert.equal(quote.immediatePaise, 100001);
  priced.rateCard.methods = [
    { name: "enabled-cards", maximumRenewalPaise: 2000000 },
  ];
  priced.rateCard.plans.Pro.monthlyPaise = 1499901;
  assert.equal(
    (await review(undefined, priced)).offers.some(
      (item) => item.label === "Pro plan",
    ),
    false,
  );
  priced.rateCard.plans.Pro.monthlyPaise = 1499900;
  assert.equal(
    (await review(undefined, priced)).offers.some(
      (item) => item.label === "Pro plan",
    ),
    true,
  );
});

test("a second upgrade adds only the remaining tier difference to the actual partial grant", async () => {
  const { owner, review, read, monthStart } = await account(
    "2028-01-30T23:59:59Z",
  );
  const oldChoice = (await review()).offers[0];
  assert.ok(oldChoice);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=180000000000
    WHERE "ownerId"=$1`,
    [owner],
  );
  await Effect.runPromise(
    applyVerifiedComputeUpgrade({
      ownerId: owner,
      monthStart,
      plan: "Starter",
      includedMilliCuMs: 3_960_000_000_000,
    }),
  );
  await assert.rejects(review(oldChoice), { _tag: "OfferChanged" });
  const { offers } = await review();
  assert.equal(offers[0]?.label, "Pro plan");
  assert.ok(!offers.some((item) => item.label === "Starter plan"));
  const { quote } = await review(offers[0]);
  assert.ok(quote?.purchase.kind === "plan");
  assert.equal(quote.purchase.consent, "replacement");
  assert.equal(quote.purchase.monthlyPaise, 400002);
  assert.equal(quote.immediatePaise, 9678);
  assert.equal(quote.remainingSeconds, 86401);
  assert.equal(quote.addedMilliCuMs, 696_782_258_064);
  assert.equal(quote.totalIncludedMilliCuMs, 4_656_782_258_064);
  assert.equal(quote.usedMilliCuMs, 180_000_000_000);
  assert.equal(quote.purchase.postgresSizes.at(-1), 56);
  const balance = await read();
  assert.equal(balance.plan, "Starter");
  assert.equal(balance.includedCuHours, 1100);
  assert.equal(balance.usedCuHours, 50);
});

test("one-time packs retain their expiry priority and carry-forward applies only to a new offer", async () => {
  const { owner, monthStart, review, read } = await account(
    "2028-11-01T00:00:00Z",
  );
  const { applyVerifiedComputePurchase } =
    await import("../src/services/compute-purchases");
  const purchaseId = randomUUID();
  await Effect.runPromise(
    applyVerifiedComputePurchase({
      ownerId: owner,
      monthStart,
      purchaseId,
      cuHours: 100,
    }).pipe(Effect.provideService(CarryForwardMonths, 1)),
  );
  await db.query(
    `UPDATE "ComputeExtensions" SET "spentMilliCuMs"=342000000000
    WHERE "purchaseId"=$1`,
    [purchaseId],
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=1062000000000,
      "purchasedUsedMilliCuMs"=342000000000 WHERE "ownerId"=$1`,
    [owner],
  );
  await db.query(`UPDATE "QuoteClock" SET instant='2028-12-31T18:00:00Z'`);
  await read();
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=684000000000
    WHERE "ownerId"=$1 AND "monthStart"='2028-12-01'`,
    [owner],
  );
  const small = (await review()).offers.find(
    (item) => item.label === "100 CU-hours",
  );
  assert.ok(small);
  const { quote } = await review(small);
  assert.ok(quote?.purchase.kind === "extension");
  // 6 hours × 4 CU, less 10 included and 5 earlier purchased CU-hours.
  assert.equal(quote.purchase.maximumUsableMilliCuMs, 32_400_000_000);
  assert.equal(quote.immediatePaise, 15000);
  assert.equal(quote.purchase.expiresAt, "2029-01-01T00:00:00.000Z");
  await assert.rejects(review(small, quotePrices, 1), { _tag: "OfferChanged" });
  const longer = (await review(undefined, quotePrices, 1)).offers.at(-1);
  const next = (await review(longer, quotePrices, 1)).quote;
  assert.ok(next?.purchase.kind === "extension");
  assert.equal(next.purchase.maximumUsableMilliCuMs, 7_200_000_000_000);
  assert.equal(next.purchase.expiresAt, "2029-02-01T00:00:00.000Z");
  assert.equal(next.immediatePaise, 210000);
  assert.equal(next.purchase.consent, "one-time");
  const result = await read();
  assert.equal(result.extensions.length, 1);
  assert.equal(result.extensions[0]?.expiresAt, "2029-01-01T00:00:00.000Z");
  assert.equal(result.purchasedRemainingMilliCuMs, 18_000_000_000);
  for (const invalid of [-1, 0.25]) {
    const options = await review(undefined, quotePrices, invalid);
    assert.deepEqual(
      options.offers.map((offer) => offer.label),
      ["Starter plan", "Pro plan"],
    );
  }
});

test("an old quote expires while the new month waits for its Account read", async () => {
  const { review, read } = await account("2028-12-31T23:59:50Z");
  const choice = (await review()).offers[0];
  assert.ok(choice);
  const [first, second] = await Promise.all([review(choice), review(choice)]);
  assert.ok(first.quote && second.quote);
  assert.notEqual(first.quote.id, second.quote.id);
  assert.equal(first.quote.immediatePaise, 0);
  await db.query(`UPDATE "QuoteClock" SET instant='2029-01-01T00:00:00Z'`);
  await assert.rejects(review(choice), { _tag: "OfferChanged" });
  const rollover = await review();
  assert.equal(rollover.expired, true);
  assert.equal(rollover.quote, null);
  assert.deepEqual(rollover.offers, []);
  assert.equal((await read()).monthStart, "2029-01-01");
  await assert.rejects(review(choice), { _tag: "OfferChanged" });
  const fresh = await review();
  assert.equal(fresh.offers.length, 5);
});

test("pricing and merchant approval remain independent and never authorize checkout", async () => {
  const { review, read } = await account("2028-03-01T00:00:00Z");
  const approvalOnly = await review(undefined, {
    merchantApproved: true,
    rateCard: null,
  });
  assert.equal(approvalOnly.offers.length, 0);
  assert.match(approvalOnly.checkoutReason, /INR prices/);
  const pricesOnly = await review();
  assert.match(pricesOnly.checkoutReason, /merchant approval/);
  const complete = { ...quotePrices, merchantApproved: true };
  const preview = await review(undefined, complete);
  assert.match(preview.checkoutReason, /unavailable/);
  const selection = preview.offers.find((item) => item.label === "Pro plan");
  assert.ok(selection);
  const paid = await review(selection, complete);
  assert.equal(paid.quote?.immediatePaise, 400002);
  assert.equal(paid.quote?.totalIncludedMilliCuMs, 28_800_000_000_000);
  assert.equal((await read()).plan, "Free");
  assert.equal((await review()).quote, null);
});
