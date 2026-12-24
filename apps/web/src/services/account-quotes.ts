import "server-only";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  AccountQuotes as quotes,
  PaymentOrders as orders,
  RenewalIntents as renewals,
  RenewalCharges as charges,
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
  type QuoteTerms,
} from "@repo/database/schema";
import settings from "../config/billing.json";
import { CarryForwardMonths, ExtensionMonths } from "./compute-purchases";
import {
  extensionFunds,
  includedRemaining,
  ownerReservations,
} from "./compute-reservations";
import { billingPlan, catalog, planTerms } from "./platform-catalog";
import { effectivePlan } from "./renewal-grace";

const billing = catalog.providers.billing;
const units = catalog.units.oneCuHourInMilliCuMilliseconds;
const paise = Schema.Int.check(Schema.isGreaterThan(0));
const identifier = Schema.NonEmptyString.check(Schema.isTrimmed());
const price = Schema.Struct({
  monthlyPaise: paise,
  providerPlanId: identifier,
});
const rateCard = Schema.Struct({
  currency: Schema.Literal("INR"),
  version: identifier,
  renewalCycles: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1200 })),
  ),
  plans: Schema.Struct({ Starter: price, Pro: price }),
  extensionPaise: Schema.Struct({ "100": paise, "500": paise, "2000": paise }),
  methods: Schema.Array(
    Schema.Struct({
      name: Schema.Literals(billing.enabledMethods),
      maximumRenewalPaise: paise,
    }),
  ),
}).check(
  Schema.makeFilter(({ methods, plans }) => {
    const uniqueMethods = new Set(methods.map((method) => method.name));
    return (
      uniqueMethods.size === methods.length &&
      plans.Starter.providerPlanId !== plans.Pro.providerPlanId &&
      plans.Starter.monthlyPaise < plans.Pro.monthlyPaise
    );
  }),
);
const checkoutBinding = Schema.Struct({
  verified: Schema.Literal(true),
  merchantId: Schema.String.check(Schema.isPattern(/^acc_[a-zA-Z0-9]+$/)),
  mode: Schema.Literals(["test", "live"]),
  loopbackPort: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ),
}).check(
  Schema.makeFilter(
    ({ mode, loopbackPort }) => mode === "test" || loopbackPort === undefined,
  ),
);
export type CheckoutBinding = typeof checkoutBinding.Type;

const decodeSettings = Schema.decodeUnknownOption(
  Schema.Struct({
    merchantApproved: Schema.Boolean,
    checkout: Schema.optionalKey(Schema.NullOr(checkoutBinding)),
    rateCard: Schema.NullOr(rateCard),
  }),
  { onExcessProperty: "error" },
);

export const BillingSettings = Context.Reference<unknown>(
  "web/BillingSettings",
  {
    defaultValue: () => settings,
  },
);

export class QuoteUnavailable extends Schema.TaggedError<QuoteUnavailable>()(
  "QuoteUnavailable",
  {},
) {}

export class OfferChanged extends Schema.TaggedError<OfferChanged>()(
  "OfferChanged",
  {},
) {}

export const QuoteSelection = Schema.Struct({
  offerKey: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});

type Grant = typeof grants.$inferSelect;
type Card = typeof rateCard.Type;
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export async function readQuoteAccount(tx: Transaction, ownerId: string) {
  const [account] = await tx
    .select()
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId))
    .for("update");
  if (!account) {
    throw new OfferChanged();
  }

  // Sample the PostgreSQL clock once after taking the owner lock. Unlike
  // an Account read, a quote must never open a grant or change a plan.
  const [clock] = await tx
    .select({
      at: sql<number>`floor(extract(epoch from clock_timestamp()))`.mapWith(
        Number,
      ),
    })
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId));
  if (!clock) {
    throw new QuoteUnavailable();
  }
  const now = DateTime.makeUnsafe(clock.at * 1000);
  const start = DateTime.startOf(now, "month");
  const monthStart = DateTime.formatIsoDateUtc(start);
  const end = DateTime.add(start, { months: 1 });
  const [grant] = await tx
    .select()
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), eq(grants.monthStart, monthStart)));
  let currentPlan = account.plan;
  if (account.planExpiresOn && account.planExpiresOn <= monthStart) {
    const [current] = await tx
      .select({ plan: effectivePlan })
      .from(accounts)
      .where(eq(accounts.ownerId, ownerId));
    if (!current) throw new QuoteUnavailable();
    currentPlan = current.plan;
  }
  return {
    grant,
    currentPlan,
    planExpiresOn: account.planExpiresOn,
    start,
    end,
    now,
  };
}

type Account = Awaited<ReturnType<typeof readQuoteAccount>> & { grant: Grant };

function planOffers(card: Card, currentPlan: string) {
  const current = planTerms(currentPlan);
  if (currentPlan === "Pro") {
    return [];
  }
  const previous = currentPlan === "Free" ? 0 : card.plans.Starter.monthlyPaise;
  const offers = [];
  for (const name of ["Starter", "Pro"] as const) {
    const target = billingPlan(name);
    const { monthlyPaise, providerPlanId } = card.plans[name];
    const methods = card.methods
      .filter((method) => monthlyPaise <= method.maximumRenewalPaise)
      .map((method) => method.name);
    if (
      target.monthlyCuHours <= current.monthlyCuHours ||
      monthlyPaise <= previous ||
      monthlyPaise > billing.maximumAutomaticRenewalPaise ||
      methods.length === 0
    ) {
      continue;
    }
    const purchase: QuoteTerms["purchase"] = {
      kind: "plan",
      plan: name,
      monthlyCuHours: target.monthlyCuHours,
      computeProfiles: target.computeProfiles,
      postgresSizes: target.postgresSizes,
      buildProfile: target.buildProfile,
      previousMonthlyPaise: previous,
      monthlyPaise,
      renewalCycles: card.renewalCycles,
      consent: currentPlan === "Free" ? "new" : "replacement",
      methods,
    };
    offers.push({ label: name + " plan", purchase, providerPlanId });
  }
  return offers;
}

function extensionOffers(card: Card, carryForwardMonths: number) {
  if (!Schema.is(ExtensionMonths)(carryForwardMonths)) {
    return [];
  }
  return billing.extensionPackCuHours.map((cuHours) => ({
    label: cuHours.toLocaleString("en-GB") + " CU-hours",
    purchase: {
      kind: "extension" as const,
      cuHours,
      carryForwardMonths,
      paise:
        card.extensionPaise[String(cuHours) as keyof Card["extensionPaise"]],
    },
    providerPlanId: null,
  }));
}

type Purchase =
  | ReturnType<typeof planOffers>[number]["purchase"]
  | ReturnType<typeof extensionOffers>[number]["purchase"];

function availableOffers(
  account: Awaited<ReturnType<typeof readQuoteAccount>>,
  card: Card | null | undefined,
  merchantApproved: boolean,
  months: number,
  checkout?: { merchantId: string; mode: string } | null,
) {
  const { grant, currentPlan } = account;
  if (!grant || !card) {
    return [];
  }
  // Provisional compute cannot fund the price difference on an upgrade.
  // Wait for the grant to reflect fallback before quoting new purchases.
  const provisional = grant.renewalState === "provisional";
  if (provisional && currentPlan === "Free") return [];
  const offers = [
    ...(provisional ? [] : planOffers(card, currentPlan)),
    ...extensionOffers(card, months),
  ];
  // The digest identifies a selection, never an authorization. Match it
  // against today's eligible offers for the authenticated owner on every write.
  const context = {
    version: "inr-v1",
    ownerId: grant.ownerId,
    monthStart: grant.monthStart,
    grantVersion: grant.catalogVersion,
    included: grant.includedMilliCuMs,
    currentPlan,
    catalogVersion: catalog.catalogVersion,
    merchantApproved,
    card,
    ...(checkout && { merchantId: checkout.merchantId, mode: checkout.mode }),
  };
  return offers.map((offer) => {
    const key = createHash("sha256")
      .update(JSON.stringify([context, offer.purchase]))
      .digest("hex");
    return { ...offer, offerKey: key };
  });
}

async function extensionTerms(
  tx: Transaction,
  account: Account,
  purchase: Extract<Purchase, { kind: "extension" }>,
) {
  const { grant, currentPlan, now, end } = account;
  const { cuHours, carryForwardMonths } = purchase;
  const plan = planTerms(currentPlan);
  const expires = DateTime.add(end, { months: carryForwardMonths });
  const holds = await ownerReservations(tx, grant.ownerId);
  const funds = await extensionFunds(
    tx,
    grant.ownerId,
    grant.monthStart,
    holds,
  );
  const ahead = funds.filter(
    (fund) => fund.expiresOn <= DateTime.formatIsoDateUtc(expires),
  );

  // Upper bound at the current plan's active CU cap. Each new month
  // spends its own included grant first. Older packs with equal or
  // earlier expiry precede this one only while they remain valid.
  const addedMilliCuMs = cuHours * units;
  let maximum = 0;
  let cursor = now;
  let boundary = end;
  let included = includedRemaining(grant);
  for (
    let month = 0;
    month <= carryForwardMonths && maximum < addedMilliCuMs;
    month++
  ) {
    const seconds =
      DateTime.toEpochSeconds(boundary) - DateTime.toEpochSeconds(cursor);
    let capacity = Math.max(
      0,
      seconds * plan.maxActiveCu * 1_000_000 - included,
    );
    const day = DateTime.formatIsoDateUtc(cursor);
    for (const fund of ahead) {
      if (fund.expiresOn <= day) {
        continue;
      }
      const spent = Math.min(fund.available, capacity);
      capacity -= spent;
      fund.available -= spent;
    }
    maximum += capacity;
    included = plan.monthlyCuHours * units;
    cursor = boundary;
    boundary = DateTime.add(boundary, { months: 1 });
  }
  return {
    immediatePaise: purchase.paise,
    addedMilliCuMs,
    purchase: {
      kind: "extension" as const,
      cuHours,
      consent: "one-time" as const,
      carryForwardMonths,
      expiresAt: DateTime.formatIso(expires),
      maxActiveCu: plan.maxActiveCu,
      maximumUsableMilliCuMs: Math.min(addedMilliCuMs, maximum),
    },
  };
}

function planChange(
  currentPlan: string,
  purchase: Extract<Purchase, { kind: "plan" }>,
  periodSeconds: number,
  remainingSeconds: number,
) {
  const priceDifference = purchase.monthlyPaise - purchase.previousMonthlyPaise;
  const increment =
    purchase.monthlyCuHours - planTerms(currentPlan).monthlyCuHours;

  // INR v1 rounds the exact difference once, half up to a paise. Compute
  // rounds down to a whole ledger unit. The products exceed JS safe integers.
  const seconds = BigInt(remainingSeconds);
  const period = BigInt(periodSeconds);
  const immediatePaise = Number(
    (BigInt(priceDifference) * seconds + period / 2n) / period,
  );
  const addedMilliCuMs = Number((BigInt(increment * units) * seconds) / period);
  return { immediatePaise, addedMilliCuMs, purchase };
}

async function quoteTerms(
  tx: Transaction,
  account: Account,
  priceVersion: string,
  purchase: Purchase,
): Promise<QuoteTerms> {
  const { currentPlan, grant, start, end, now } = account;
  const periodSeconds =
    DateTime.toEpochSeconds(end) - DateTime.toEpochSeconds(start);
  const remainingSeconds =
    DateTime.toEpochSeconds(end) - DateTime.toEpochSeconds(now);
  const terms =
    purchase.kind === "plan"
      ? planChange(currentPlan, purchase, periodSeconds, remainingSeconds)
      : await extensionTerms(tx, account, purchase);
  return {
    version: "inr-v1",
    currency: "INR",
    catalogVersion: catalog.catalogVersion,
    grantVersion: grant.catalogVersion,
    priceVersion,
    currentPlan,
    includedMilliCuMs: grant.includedMilliCuMs,
    totalIncludedMilliCuMs:
      grant.includedMilliCuMs +
      (purchase.kind === "plan" ? terms.addedMilliCuMs : 0),
    usedMilliCuMs: grant.usedMilliCuMs,
    purchasedUsedMilliCuMs: grant.purchasedUsedMilliCuMs,
    periodEnd: DateTime.formatIso(end),
    periodSeconds,
    remainingSeconds,
    ...terms,
  };
}

function checkoutReason(approved: boolean, priced: boolean) {
  if (!approved && !priced) {
    return "Upgrades are unavailable. Checkout needs merchant approval and INR prices.";
  }
  if (!approved) {
    return "Checkout needs merchant approval.";
  }
  if (!priced) {
    return "Checkout needs verified INR prices.";
  }
  return "Checkout is unavailable pending payment verification.";
}

export const billingPolicy = Effect.fn("billingPolicy")(function* () {
  const config = Option.getOrUndefined(decodeSettings(yield* BillingSettings));
  const card = config?.rateCard;
  const merchantApproved = config?.merchantApproved === true;
  const months = yield* CarryForwardMonths;
  return {
    card,
    merchantApproved,
    checkout: merchantApproved && card ? config?.checkout : null,
    offersFor: (account: Awaited<ReturnType<typeof readQuoteAccount>>) =>
      availableOffers(
        account,
        card,
        merchantApproved,
        months,
        config?.checkout,
      ),
  };
});

// A newer quote or one-time pack must not hide the paid plan's renewal.
export async function paidPeriod(
  tx: Transaction,
  ownerId: string,
  account: Awaited<ReturnType<typeof readQuoteAccount>>,
) {
  if (
    !account.grant ||
    account.currentPlan === "Free" ||
    account.planExpiresOn !== DateTime.formatIsoDateUtc(account.end)
  ) {
    return;
  }
  const [paidOrder] = await tx
    .select({ quote: quotes, order: orders })
    .from(quotes)
    .innerJoin(orders, eq(orders.quoteId, quotes.quoteId))
    .where(
      and(
        eq(quotes.ownerId, ownerId),
        eq(quotes.monthStart, account.grant.monthStart),
        eq(orders.state, "granted"),
        sql`${quotes.terms}->'purchase'->>'plan' = ${account.currentPlan}`,
      ),
    )
    .limit(1);
  // A settled invoice refers to the original consent, even after the first
  // month. Keep its immutable quote separate from the current period dates.
  const [collection] = account.grant.renewalPaymentId
    ? await tx
        .select({ quote: quotes, order: orders, intent: renewals })
        .from(charges)
        .innerJoin(
          renewals,
          eq(renewals.subscriptionId, charges.subscriptionId),
        )
        .innerJoin(quotes, eq(quotes.quoteId, renewals.quoteId))
        .innerJoin(orders, eq(orders.quoteId, quotes.quoteId))
        .where(
          and(
            eq(charges.paymentId, account.grant.renewalPaymentId),
            eq(charges.period, account.grant.monthStart),
            eq(charges.state, "captured"),
            eq(renewals.ownerId, ownerId),
            eq(quotes.ownerId, ownerId),
            eq(orders.state, "granted"),
          ),
        )
    : [];
  const receipt = paidOrder ?? collection;
  if (!receipt) return;
  const { terms } = receipt.quote;
  const { purchase } = terms;
  const periodEnd = DateTime.formatIso(account.end);
  const paidPlan = paidOrder ? undefined : collection?.intent.nextPlan;
  if (
    purchase.kind !== "plan" ||
    (paidPlan ?? purchase.plan) !== account.currentPlan ||
    (purchase.consent === "new") !== (terms.currentPlan === "Free") ||
    (paidOrder &&
      (terms.periodEnd !== periodEnd ||
        terms.totalIncludedMilliCuMs !== account.grant.includedMilliCuMs))
  ) {
    return;
  }
  // An upgrade may have been paid before the owner changes the original
  // renewal. The owner and UTC boundary identify the actual collector.
  const [slot] = await tx
    .select()
    .from(renewals)
    .where(
      and(
        eq(renewals.ownerId, ownerId),
        or(
          eq(renewals.startsOn, account.planExpiresOn),
          collection ? eq(renewals.id, collection.intent.id) : undefined,
        ),
        isNull(renewals.replacedBy),
      ),
    )
    .orderBy(desc(renewals.startsOn))
    .limit(1);
  const renewal =
    slot?.quoteId === receipt.quote.quoteId || slot?.nextPlan === "Free"
      ? slot
      : undefined;
  let cycles = renewal?.downgrade?.cycles ?? purchase.renewalCycles;
  if (renewal && cycles && renewal.startsOn < account.planExpiresOn) {
    // Count scheduled UTC boundaries, not webhook deliveries or retries.
    const first = DateTime.toPartsUtc(DateTime.makeUnsafe(renewal.startsOn));
    const next = DateTime.toPartsUtc(account.end);
    cycles -= (next.year - first.year) * 12 + next.month - first.month;
    if (cycles <= 0) return;
  }

  const [previous] = slot
    ? await tx
        .select({ renewal: renewals, quote: quotes, order: orders })
        .from(renewals)
        .innerJoin(quotes, eq(quotes.quoteId, renewals.quoteId))
        .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
        .where(
          and(
            eq(renewals.ownerId, ownerId),
            lte(renewals.startsOn, account.planExpiresOn),
            renewal
              ? eq(renewals.replacedBy, renewal.id)
              : eq(renewals.id, slot.id),
          ),
        )
    : [];
  return {
    ...receipt,
    purchase,
    previous,
    renewal,
    currentPlan: account.currentPlan,
    cycles,
    monthStart: account.grant.monthStart,
    periodEnd,
  };
}

type PaidPeriod = NonNullable<Awaited<ReturnType<typeof paidPeriod>>>;

export function renewalOffer(
  { quote, order, purchase }: Pick<PaidPeriod, "quote" | "order" | "purchase">,
  card: Card | null | undefined,
  checkout: CheckoutBinding | null | undefined,
) {
  if (
    !card?.renewalCycles ||
    !checkout ||
    checkout.mode !== order.mode ||
    checkout.merchantId !== order.merchantId ||
    card.version !== quote.terms.priceVersion ||
    card.renewalCycles !== purchase.renewalCycles ||
    !quote.providerPlanId ||
    !/^plan_[a-zA-Z0-9]{14}$/.test(quote.providerPlanId)
  ) {
    return;
  }
  const offer = planOffers(card, quote.terms.currentPlan).find(
    (item) =>
      item.providerPlanId === quote.providerPlanId &&
      item.purchase.plan === purchase.plan &&
      item.purchase.consent === purchase.consent &&
      item.purchase.previousMonthlyPaise === purchase.previousMonthlyPaise &&
      item.purchase.monthlyPaise === purchase.monthlyPaise &&
      item.purchase.monthlyCuHours === purchase.monthlyCuHours,
  );
  const methods = offer?.purchase.methods
    .filter((method) => purchase.methods.includes(method))
    .map((method) => (method === "enabled-cards" ? "card" : "upi"));
  if (!methods?.length) return;
  return {
    planId: quote.providerPlanId,
    cycles: card.renewalCycles,
    amount: purchase.monthlyPaise,
    methods,
    start: DateTime.toEpochSeconds(DateTime.makeUnsafe(quote.terms.periodEnd)),
  };
}

function starterTerms(paid: PaidPeriod, card: Card | null | undefined) {
  if (paid.currentPlan !== "Pro" || !card?.renewalCycles) return;
  const starter = planOffers(card, "Free").find(
    (item) => item.purchase.plan === "Starter",
  );
  if (!starter || !/^plan_[a-zA-Z0-9]{14}$/.test(starter.providerPlanId))
    return;
  return {
    priceVersion: card.version,
    planId: starter.providerPlanId,
    cycles: card.renewalCycles,
    amount: starter.purchase.monthlyPaise,
    monthlyCuHours: starter.purchase.monthlyCuHours,
    methods: starter.purchase.methods.map((method) =>
      method === "enabled-cards" ? "card" : "upi",
    ),
    start: DateTime.toEpochSeconds(DateTime.makeUnsafe(paid.periodEnd)),
  };
}

export function currentOffer(
  paid: PaidPeriod,
  card: Card | null | undefined,
  checkout: CheckoutBinding | null | undefined,
) {
  if (paid.renewal && paid.renewal.startsOn <= paid.monthStart) return;
  if (!paid.renewal?.nextPlan) return renewalOffer(paid, card, checkout);
  if (
    paid.renewal.nextPlan === "Free" ||
    !checkout ||
    checkout.mode !== paid.order.mode ||
    checkout.merchantId !== paid.order.merchantId
  )
    return;
  const terms = starterTerms(paid, card);
  if (terms && isDeepStrictEqual(terms, paid.renewal.downgrade)) return terms;
}

export function changeOptions(
  paid: PaidPeriod,
  card: Card | null | undefined,
  checkout: CheckoutBinding | null | undefined,
) {
  const slot = paid.renewal ?? paid.previous?.renewal;
  if (
    !checkout ||
    checkout.mode !== paid.order.mode ||
    checkout.merchantId !== paid.order.merchantId ||
    slot?.state === "replacing" ||
    slot?.state === "review" ||
    slot?.nextPlan === "Free"
  )
    return {};
  // Bind the decision to the paid period and the collector shown. A stale
  // tab cannot cancel a newly authorized replacement.
  const cancelKey = createHash("sha256")
    .update(
      JSON.stringify([
        paid.quote.ownerId,
        paid.quote.quoteId,
        paid.periodEnd,
        slot?.id,
        "Free",
      ]),
    )
    .digest("hex");
  const terms = !slot?.nextPlan ? starterTerms(paid, card) : undefined;
  const downgrade = terms && {
    terms,
    key: createHash("sha256")
      .update(JSON.stringify([cancelKey, terms]))
      .digest("hex"),
  };
  return { cancelKey, downgrade };
}

export const accountQuotes = Effect.fn("accountQuotes")(function* (
  ownerId: string,
  selection?: typeof QuoteSelection.Type,
) {
  const { card, merchantApproved, checkout, offersFor } =
    yield* billingPolicy();
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const account = await readQuoteAccount(tx, ownerId);
        const { grant, now, end } = account;
        const offers = offersFor(account);
        const paidPlan = await paidPeriod(tx, ownerId, account);
        const changes = paidPlan && changeOptions(paidPlan, card, checkout);
        const downgrade = changes?.downgrade;
        const scheduled = paidPlan?.renewal?.downgrade;
        const free = paidPlan?.renewal?.nextPlan === "Free";
        const [lastChange] = await tx
          .select({
            startsOn: renewals.startsOn,
            plan: renewals.nextPlan,
            state: renewals.state,
          })
          .from(renewals)
          .where(
            and(
              eq(renewals.ownerId, ownerId),
              isNull(renewals.replacedBy),
              sql`${renewals.nextPlan} is not null`,
              lte(renewals.startsOn, DateTime.formatIsoDateUtc(account.start)),
            ),
          )
          .orderBy(desc(renewals.startsOn))
          .limit(1);
        const renewalCharges = await tx
          .select({
            state: charges.state,
            amount: charges.amount,
            period: charges.period,
          })
          .from(charges)
          .innerJoin(
            renewals,
            eq(renewals.subscriptionId, charges.subscriptionId),
          )
          .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
          .where(
            and(
              eq(renewals.ownerId, ownerId),
              eq(orders.mode, charges.mode),
              eq(orders.merchantId, charges.merchantId),
              inArray(charges.state, [
                "refunding",
                "refunded",
                "review",
                "waiting",
              ]),
            ),
          )
          .orderBy(desc(charges.period), desc(charges.paymentId))
          .limit(10);

        if (selection) {
          const offer = offers.find(
            (item) => item.offerKey === selection.offerKey,
          );
          if (!card || !grant || !offer) {
            throw new OfferChanged();
          }
          const expires = Math.min(
            DateTime.toEpochSeconds(now) + billing.purchaseQuoteTtlSeconds,
            DateTime.toEpochSeconds(end),
          );
          await tx.insert(quotes).values({
            ownerId,
            monthStart: grant.monthStart,
            offerKey: offer.offerKey,
            issuedAt: DateTime.toDateUtc(now),
            expiresAt: DateTime.toDateUtc(DateTime.makeUnsafe(expires * 1000)),
            providerPlanId: offer.providerPlanId,
            terms: await quoteTerms(
              tx,
              { ...account, grant },
              card.version,
              offer.purchase,
            ),
          });
        }

        const [latest] = await tx
          .select()
          .from(quotes)
          .where(eq(quotes.ownerId, ownerId))
          .orderBy(desc(quotes.sequence))
          .limit(1);
        const [payment, ...previousPayments] = await tx
          .select({
            quoteId: orders.quoteId,
            state: orders.state,
            terms: quotes.terms,
            issuedAt: quotes.issuedAt,
            grantedAt: orders.grantedAt,
          })
          .from(orders)
          .innerJoin(quotes, eq(quotes.quoteId, orders.quoteId))
          .where(eq(quotes.ownerId, ownerId))
          .orderBy(desc(quotes.sequence))
          .limit(10);
        const validForMs = latest
          ? latest.expiresAt.getTime() - DateTime.toEpochMillis(now)
          : 0;
        const paid =
          payment?.quoteId === latest?.quoteId && !!payment?.grantedAt;
        const expired = !!latest && !paid && validForMs <= 0;
        const stale =
          !!latest &&
          !expired &&
          !paid &&
          !offers.some((offer) => offer.offerKey === latest.offerKey);
        return {
          awaitingReset: !grant,
          renewalCharges,
          lastChange,
          renewal: paidPlan
            ? {
                cancelKey: changes?.cancelKey,
                downgrade: downgrade && {
                  key: downgrade.key,
                  amount: downgrade.terms.amount,
                  cycles: downgrade.terms.cycles,
                },
                quoteId: paidPlan.renewal?.id ?? paidPlan.quote.quoteId,
                currentPlan: paidPlan.currentPlan,
                replacement: paidPlan.purchase.consent === "replacement",
                previousState: paidPlan.previous?.renewal.state,
                previousPlan:
                  paidPlan.previous?.renewal.nextPlan ??
                  (paidPlan.previous?.quote.terms.purchase.kind === "plan"
                    ? paidPlan.previous.quote.terms.purchase.plan
                    : undefined),
                plan: paidPlan.renewal?.nextPlan ?? paidPlan.purchase.plan,
                state: paidPlan.renewal?.state ?? ("incomplete" as const),
                available: !!currentOffer(paidPlan, card, checkout),
                cycles: free ? 0 : paidPlan.cycles,
                startsAt: paidPlan.periodEnd,
                monthlyPaise: free
                  ? 0
                  : (scheduled?.amount ?? paidPlan.purchase.monthlyPaise),
                monthlyCuHours: free
                  ? catalog.plans.free.monthlyCuHours
                  : (scheduled?.monthlyCuHours ??
                    paidPlan.purchase.monthlyCuHours),
              }
            : null,
          offers: offers.map(({ label, offerKey }) => ({ label, offerKey })),
          payment: payment ?? null,
          previousPayments,
          checkoutReason: checkout
            ? ""
            : checkoutReason(merchantApproved, !!card),
          expired,
          stale,
          quote:
            latest && !paid && !expired && !stale
              ? {
                  offerKey: latest.offerKey,
                  validForMs,
                  id: latest.quoteId,
                  issuedAt: latest.issuedAt.toISOString(),
                  expiresAt: latest.expiresAt.toISOString(),
                  ...latest.terms,
                }
              : null,
        };
      }),
    catch: (error) =>
      error instanceof OfferChanged ? error : new QuoteUnavailable(),
  });
});
