import "server-only";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, gt, isNull, lte, or, sql } from "@repo/database/drizzle-orm";
import {
  RenewalIntents as renewals,
  PaymentOrders as orders,
  PaymentInbox as inbox,
} from "@repo/database/schema";
import {
  billingPolicy,
  OfferChanged,
  paidPeriod,
  readQuoteAccount,
  renewalOffer,
} from "./account-quotes";
import {
  matchesMandate,
  PaymentRejected,
  PaymentUnavailable,
  razorpay,
  type ProviderSubscription,
} from "./razorpay";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Policy = Effect.Success<ReturnType<typeof billingPolicy>>;
type Renewal = typeof renewals.$inferSelect;

function store<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof PaymentRejected || cause instanceof OfferChanged
        ? new PaymentRejected()
        : new PaymentUnavailable(),
  });
}

async function currentPeriod(
  tx: Transaction,
  ownerId: string,
  quoteId: string,
  policy: Policy,
) {
  const account = await readQuoteAccount(tx, ownerId);
  const paid = await paidPeriod(tx, ownerId, account);
  if (!paid || paid.quote.quoteId !== quoteId) throw new PaymentRejected();
  const offer = renewalOffer(paid, policy.card, policy.checkout);
  if (!offer) throw new PaymentRejected();
  return { ...paid, offer };
}

type Period = Awaited<ReturnType<typeof currentPeriod>>;
type Provider = Effect.Success<ReturnType<typeof razorpay>>;
type Terms = Pick<Period, "order" | "offer" | "quote">;

function matchesSubscription(
  period: Terms,
  intent: Renewal,
  observed: ProviderSubscription,
) {
  return !observed.paid_count && matchesMandate(period, intent, observed);
}

async function reserve(ownerId: string, quoteId: string, policy: Policy) {
  return database.transaction(async (tx) => {
    const period = await currentPeriod(tx, ownerId, quoteId, policy);
    if (period.renewal) {
      if (
        period.renewal.state !== "pending" ||
        !period.renewal.subscriptionId
      ) {
        throw new PaymentRejected();
      }
      return { period, intent: period.renewal };
    }
    if (period.previous) {
      // Only explicit replacement consent moves the slot. Keep the old
      // binding and fence reads that started before this decision.
      const previous = period.previous.renewal;
      const [retired] = await tx
        .update(renewals)
        .set({
          replacedBy: quoteId,
          checkAt: null,
          revision: sql`${renewals.revision}+1`,
        })
        .where(
          and(
            eq(renewals.quoteId, previous.quoteId),
            eq(renewals.revision, previous.revision),
            isNull(renewals.replacedBy),
          ),
        )
        .returning();
      if (!retired) throw new PaymentRejected();
      period.previous.renewal = retired;
    }
    const [intent] = await tx
      .insert(renewals)
      .values({
        ownerId,
        quoteId,
        startsOn: period.quote.terms.periodEnd.slice(0, 10),
        state: period.previous ? "replacing" : "unknown",
        requestedAt: sql`clock_timestamp()`,
        checkAt: sql`clock_timestamp()+interval '30 seconds'`,
      })
      .returning();
    if (!intent) throw new PaymentUnavailable();
    return { period, intent };
  });
}

// Persist the next action before sending it. A replacing row proves no
// replacement create has been sent. Once unknown, only lookup is safe.
async function advanceHandoff(
  intent: Renewal,
  previous: Renewal,
  policy: Policy,
  action: "cancel" | "create" | "review",
  subscriptionId?: string,
) {
  return database.transaction(async (tx) => {
    const current = await currentPeriod(
      tx,
      intent.ownerId,
      intent.quoteId,
      policy,
    );
    const prior = current.previous?.renewal;
    if (
      !prior ||
      prior.quoteId !== previous.quoteId ||
      prior.replacedBy !== intent.quoteId ||
      current.renewal?.state !== intent.state ||
      (action !== "review" && intent.state !== "replacing") ||
      current.renewal.revision !== intent.revision
    )
      throw new PaymentUnavailable();

    const [saved] = await tx
      .update(renewals)
      .set({
        state:
          action === "review"
            ? "review"
            : action === "create"
              ? "cancelled"
              : "unknown",
        subscriptionId,
        cancelRequestedAt:
          action === "cancel" ? sql`clock_timestamp()` : undefined,
        checkAt: null,
        revision: sql`${renewals.revision}+1`,
      })
      .where(
        and(
          eq(renewals.quoteId, previous.quoteId),
          eq(renewals.revision, previous.revision),
          action === "cancel"
            ? or(
                isNull(renewals.cancelRequestedAt),
                lte(
                  renewals.cancelRequestedAt,
                  sql`clock_timestamp()-interval '30 seconds'`,
                ),
              )
            : undefined,
        ),
      )
      .returning();
    if (!saved) throw new PaymentUnavailable();
    if (action === "cancel") return saved;

    const [next] = await tx
      .update(renewals)
      .set({
        state: action === "create" ? "unknown" : "review",
        requestedAt: action === "create" ? sql`clock_timestamp()` : undefined,
        checkAt:
          action === "create"
            ? sql`clock_timestamp()+interval '30 seconds'`
            : null,
        revision: sql`${renewals.revision}+1`,
      })
      .where(
        and(
          eq(renewals.quoteId, intent.quoteId),
          eq(renewals.revision, intent.revision),
        ),
      )
      .returning();
    if (!next) throw new PaymentUnavailable();
    return next;
  });
}

function previousTerms(period: Period, policy: Policy) {
  const old = period.previous;
  if (!old) return;
  const purchase = old.quote.terms.purchase;
  if (
    old.renewal.state === "review" ||
    old.quote.ownerId !== period.quote.ownerId ||
    old.order.state !== "granted" ||
    purchase.kind !== "plan" ||
    purchase.plan !== period.quote.terms.currentPlan ||
    old.quote.terms.periodEnd !== period.quote.terms.periodEnd
  )
    return;

  const offer = renewalOffer(
    { ...old, purchase },
    policy.card,
    policy.checkout,
  );
  if (offer) return { ...old, offer };
}

function stopped(observed: ProviderSubscription) {
  return observed.status === "cancelled" || observed.status === "expired";
}

const replaceRenewal = Effect.fn("replaceRenewal")(function* (
  provider: Provider,
  policy: Policy,
  period: Period,
  intent: Renewal,
) {
  const old = period.previous;
  if (!old) return yield* new PaymentRejected();
  const review = () =>
    store(() => advanceHandoff(intent, old.renewal, policy, "review"));
  const terms = previousTerms(period, policy);
  if (!terms) return yield* review();
  let previous = old.renewal;
  const id =
    previous.subscriptionId ??
    (yield* provider.findSubscription(
      terms,
      terms.offer,
      Math.floor(previous.requestedAt.getTime() / 1000),
    ));
  if (!id) return yield* new PaymentUnavailable();
  if (id === "review") return yield* review();

  let observed = yield* provider.fetchSubscription(id);
  if (observed.id !== id || !matchesSubscription(terms, previous, observed)) {
    return yield* review();
  }
  if (!stopped(observed)) {
    if (
      previous.state === "cancelled" ||
      !["authenticated", "created"].includes(observed.status)
    ) {
      return yield* review();
    }
    previous = yield* store(() =>
      advanceHandoff(intent, previous, policy, "cancel", id),
    );
    yield* provider.cancelSubscription(id);
    // Don't release the new Checkout based on an acknowledgement alone.
    observed = yield* provider.fetchSubscription(id);
    if (!matchesSubscription(terms, previous, observed) || !stopped(observed)) {
      return yield* new PaymentUnavailable();
    }
  }
  const next = yield* store(() =>
    advanceHandoff(intent, previous, policy, "create", id),
  );
  const created = yield* provider.createSubscription(period, period.offer);
  return yield* store(() => record(next, policy, created, "create"));
});

function subscriptionState(
  period: Period,
  intent: Renewal,
  observed: ProviderSubscription,
): Renewal["state"] {
  if (stopped(observed)) {
    return "cancelled";
  }
  if (observed.status === "created" && intent.state !== "authorized") {
    return "pending";
  }
  if (
    observed.status === "authenticated" &&
    observed.payment_method &&
    period.offer.methods.some((method) => method === observed.payment_method)
  ) {
    return "authorized";
  }
  return "review";
}

async function record(
  intent: Renewal,
  policy: Policy,
  observed: ProviderSubscription,
  source: "create" | "fetch",
) {
  return database.transaction(async (tx) => {
    const { ownerId, quoteId } = intent;
    // A delivery can arrive before we have the subscription ID locally.
    // Serialize binding and inbox delivery on the same provider identity.
    await tx.execute(
      sql`select pg_advisory_xact_lock(9601,hashtext(${observed.id}))`,
    );
    const period = await currentPeriod(tx, ownerId, quoteId, policy);
    if (period.renewal?.revision !== intent.revision) return;
    const valid = matchesSubscription(period, intent, observed);
    // The owner hasn't seen this subscription at creation. Only a later
    // authenticated read can confirm the separate Checkout decision.
    const expected = source === "fetch" || observed.status === "created";
    let state =
      valid && expected
        ? subscriptionState(period, intent, observed)
        : "review";
    if (valid) {
      const events = await tx
        .update(inbox)
        .set({ checkedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(inbox.subscriptionId, observed.id),
            eq(inbox.merchantId, period.order.merchantId),
            eq(inbox.mode, period.order.mode),
            isNull(inbox.checkedAt),
          ),
        )
        .returning({ event: inbox.event });
      if (
        state !== "cancelled" &&
        events.some((row) => row.event === "subscription.cancelled")
      ) {
        state = "review";
      }
    }
    const [saved] = await tx
      .update(renewals)
      .set({
        subscriptionId: valid ? observed.id : intent.subscriptionId,
        state,
        checkAt:
          state === "pending"
            ? sql`clock_timestamp()+interval '30 seconds'`
            : state === "authorized"
              ? sql`clock_timestamp()+interval '6 hours'`
              : null,
        revision: sql`${renewals.revision} + 1`,
      })
      .where(
        and(
          eq(renewals.quoteId, quoteId),
          eq(renewals.revision, intent.revision),
        ),
      )
      .returning();
    return saved;
  });
}

const verifyRenewal = Effect.fn("verifyRenewal")(function* (
  provider: Provider,
  policy: Policy,
  period: Period,
  intent: Renewal,
  id: string,
) {
  const observed = yield* provider.fetchSubscription(id);
  if (observed.id !== id) return yield* new PaymentUnavailable();
  if (period.previous) {
    const previous = previousTerms(period, policy);
    if (!previous) return yield* new PaymentRejected();
    const old = previous.renewal;
    if (
      !old.subscriptionId ||
      old.replacedBy !== intent.quoteId ||
      old.state !== "cancelled"
    ) {
      return yield* new PaymentRejected();
    }
    const prior = yield* provider.fetchSubscription(old.subscriptionId);
    if (!stopped(prior) || !matchesSubscription(previous, old, prior)) {
      return yield* store(() => advanceHandoff(intent, old, policy, "review"));
    }
  }
  return yield* store(() => record(intent, policy, observed, "fetch"));
});

export const beginRenewal = Effect.fn("beginRenewal")(function* (
  ownerId: string,
  quoteId: string,
) {
  const policy = yield* billingPolicy();
  if (!policy.checkout) return yield* new PaymentUnavailable();
  const provider = yield* razorpay(policy.checkout);
  const paid = yield* store(() =>
    database.transaction((tx) => currentPeriod(tx, ownerId, quoteId, policy)),
  );
  yield* provider.verifyPlan(paid.offer);

  // Recheck under the owner lock after the plan read. Only the transaction
  // that inserted this slot can send a create, including after a crash.
  const { period, intent } = yield* store(() =>
    reserve(ownerId, quoteId, policy),
  );
  let saved;
  if (intent.state === "replacing") {
    saved = yield* replaceRenewal(provider, policy, period, intent);
  } else if (intent.subscriptionId) {
    saved = yield* verifyRenewal(
      provider,
      policy,
      period,
      intent,
      intent.subscriptionId,
    );
  } else {
    const observed = yield* provider.createSubscription(period, period.offer);
    saved = yield* store(() => record(intent, policy, observed, "create"));
  }
  if (saved?.state !== "pending" || !saved.subscriptionId) {
    return yield* new PaymentUnavailable();
  }
  return {
    key: provider.key,
    subscriptionId: saved.subscriptionId,
    methods: period.offer.methods,
  };
});

export const checkRenewal = Effect.fn("checkRenewal")(function* (
  ownerId: string,
  quoteId: string,
  reply?: {
    razorpay_subscription_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  },
) {
  const policy = yield* billingPolicy();
  if (!policy.checkout) return yield* new PaymentUnavailable();
  const provider = yield* razorpay(policy.checkout);
  const period = yield* store(() =>
    database.transaction((tx) => currentPeriod(tx, ownerId, quoteId, policy)),
  );
  const intent = period.renewal;
  if (!intent) return yield* new PaymentRejected();
  if (
    reply &&
    (reply.razorpay_subscription_id !== intent.subscriptionId ||
      !provider.verifySubscription(
        intent.subscriptionId,
        reply.razorpay_payment_id,
        reply.razorpay_signature,
      ))
  ) {
    return yield* new PaymentRejected();
  }
  if (intent.state === "review" || intent.state === "cancelled") {
    return intent.state;
  }

  yield* provider.verifyPlan(period.offer);
  if (intent.state === "replacing") {
    const saved = yield* replaceRenewal(provider, policy, period, intent);
    return saved?.state;
  }
  const id =
    intent.subscriptionId ??
    (yield* provider.findSubscription(
      period,
      period.offer,
      Math.floor(intent.requestedAt.getTime() / 1000),
    ));
  if (!id) return "unknown";
  if (id === "review") {
    yield* store(() =>
      database
        .update(renewals)
        .set({
          state: "review",
          checkAt: null,
          revision: sql`${renewals.revision}+1`,
        })
        .where(
          and(
            eq(renewals.quoteId, quoteId),
            eq(renewals.revision, intent.revision),
          ),
        ),
    );
    return "review";
  }
  const saved = yield* verifyRenewal(provider, policy, period, intent, id);
  return saved?.state;
});

export const recoverRenewals = Effect.fn("recoverRenewals")(function* () {
  const { checkout } = yield* billingPolicy();
  if (!checkout) return;
  const due = yield* store(() =>
    database.transaction(async (tx) => {
      const rows = await tx
        .select({ ownerId: renewals.ownerId, quoteId: renewals.quoteId })
        .from(renewals)
        .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
        .where(
          and(
            eq(orders.merchantId, checkout.merchantId),
            eq(orders.mode, checkout.mode),
            eq(orders.state, "granted"),
            isNull(renewals.replacedBy),
            gt(
              renewals.startsOn,
              sql`(clock_timestamp() at time zone 'UTC')::date`,
            ),
            lte(renewals.checkAt, sql`clock_timestamp()`),
          ),
        )
        .orderBy(renewals.checkAt)
        .limit(16)
        .for("update", { of: renewals, skipLocked: true });
      for (const row of rows) {
        await tx
          .update(renewals)
          .set({ checkAt: sql`clock_timestamp()+interval '30 seconds'` })
          .where(eq(renewals.quoteId, row.quoteId));
      }
      return rows;
    }),
  );
  yield* Effect.forEach(
    due,
    ({ ownerId, quoteId }) =>
      checkRenewal(ownerId, quoteId).pipe(Effect.catch(() => Effect.void)),
    { concurrency: 4, discard: true },
  );
});
