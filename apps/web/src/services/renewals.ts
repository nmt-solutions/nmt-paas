import "server-only";
import { randomUUID } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import {
  and,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  AccountQuotes as quotes,
  UserAccounts as accounts,
  RenewalIntents as renewals,
  RenewalCharges as charges,
  PaymentOrders as orders,
  PaymentInbox as inbox,
} from "@repo/database/schema";
import { currentMonth, lockAccountPlan } from "./account";
import { endGrace } from "./renewal-grace";
import {
  billingPolicy,
  changeOptions,
  OfferChanged,
  paidPeriod,
  readQuoteAccount,
  currentOffer,
} from "./account-quotes";
import {
  matchesCollection,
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
  }).pipe(Effect.uninterruptible);
}

async function currentPeriod(
  tx: Transaction,
  ownerId: string,
  quoteId: string,
  policy: Policy,
) {
  const account = await readQuoteAccount(tx, ownerId);
  const paid = await paidPeriod(tx, ownerId, account);
  if (
    !paid ||
    (paid.renewal?.id ?? paid.quote.quoteId) !== quoteId ||
    paid.renewal?.nextPlan === "Free"
  )
    throw new PaymentRejected();
  const offer = currentOffer(paid, policy.card, policy.checkout);
  if (!offer) throw new PaymentRejected();
  return { ...paid, offer, renewalId: quoteId };
}

type Period = Awaited<ReturnType<typeof currentPeriod>>;
type Provider = Effect.Success<ReturnType<typeof razorpay>>;
type Terms = Pick<Period, "order" | "quote">;

function matchesSubscription(
  period: Terms,
  intent: Renewal,
  observed: ProviderSubscription,
) {
  return !observed.paid_count && matchesMandate(period, intent, observed);
}

async function retire(tx: Transaction, previous: Renewal, successor: string) {
  const [retired] = await tx
    .update(renewals)
    .set({
      replacedBy: successor,
      checkAt: null,
      revision: sql`${renewals.revision}+1`,
    })
    .where(
      and(
        eq(renewals.id, previous.id),
        eq(renewals.revision, previous.revision),
        isNull(renewals.replacedBy),
      ),
    )
    .returning();
  if (!retired) throw new PaymentRejected();
  return retired;
}

async function reserve(ownerId: string, quoteId: string, policy: Policy) {
  return database.transaction(async (tx) => {
    const period = await currentPeriod(tx, ownerId, quoteId, policy);
    if (period.renewal?.state === "ready" && period.renewal.downgrade) {
      const [intent] = await tx
        .update(renewals)
        .set({
          state: "unknown",
          requestedAt: sql`clock_timestamp()`,
          checkAt: sql`clock_timestamp()+interval '30 seconds'`,
          revision: sql`${renewals.revision}+1`,
        })
        .where(
          and(
            eq(renewals.id, quoteId),
            eq(renewals.state, "ready"),
            gt(
              renewals.startsOn,
              sql`(clock_timestamp() at time zone 'UTC')::date`,
            ),
          ),
        )
        .returning();
      if (!intent) throw new PaymentRejected();
      return { period, intent };
    }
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
      period.previous.renewal = await retire(tx, previous, quoteId);
    }
    const [intent] = await tx
      .insert(renewals)
      .values({
        ownerId,
        id: quoteId,
        quoteId,
        startsOn: period.quote.terms.periodEnd.slice(0, 10),
        state:
          period.previous && period.previous.renewal.nextPlan !== "Free"
            ? "replacing"
            : "unknown",
        requestedAt: sql`clock_timestamp()`,
        checkAt: sql`clock_timestamp()+interval '30 seconds'`,
      })
      .returning();
    if (!intent) throw new PaymentUnavailable();
    return { period, intent };
  });
}

// A cancellation can still need confirmation after midnight. Resolve
// it by its saved identities even after the paid period has closed.
async function pendingChange(tx: Transaction, ownerId: string, id: string) {
  const [intent] = await tx
    .select()
    .from(renewals)
    .where(
      and(
        eq(renewals.id, id),
        eq(renewals.ownerId, ownerId),
        isNull(renewals.replacedBy),
        eq(renewals.state, "replacing"),
        sql`${renewals.nextPlan} is not null`,
      ),
    );
  if (!intent) return;
  const [previous] = await tx
    .select({ renewal: renewals, quote: quotes, order: orders })
    .from(renewals)
    .innerJoin(quotes, eq(quotes.quoteId, renewals.quoteId))
    .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
    .where(
      and(
        eq(renewals.replacedBy, id),
        eq(renewals.ownerId, ownerId),
        lte(renewals.startsOn, intent.startsOn),
        eq(quotes.ownerId, ownerId),
      ),
    );
  if (!previous) throw new PaymentRejected();
  return { renewal: intent, previous };
}

// Persist the next action before sending it. A replacing row proves no
// replacement create has been sent. Once unknown, only lookup is safe.
async function advanceHandoff(
  intent: Renewal,
  previous: Renewal,
  policy: Policy,
  action: "cancel" | "confirmed" | "review",
  subscriptionId?: string,
) {
  return database.transaction(async (tx) => {
    await tx
      .select({ owner: accounts.ownerId })
      .from(accounts)
      .where(eq(accounts.ownerId, intent.ownerId))
      .for("update");
    const current =
      intent.nextPlan && intent.state === "replacing"
        ? await pendingChange(tx, intent.ownerId, intent.id)
        : await currentPeriod(tx, intent.ownerId, intent.id, policy);
    const prior = current?.previous?.renewal;
    if (
      !prior ||
      prior.id !== previous.id ||
      prior.replacedBy !== intent.id ||
      current?.renewal?.state !== intent.state ||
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
            : action === "confirmed"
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
          eq(renewals.id, previous.id),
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

    const createNow = action === "confirmed" && !intent.nextPlan;
    const [next] = await tx
      .update(renewals)
      .set({
        state:
          action === "review"
            ? "review"
            : intent.nextPlan === "Free"
              ? "cancelled"
              : intent.nextPlan === "Starter"
                ? "ready"
                : "unknown",
        requestedAt: createNow ? sql`clock_timestamp()` : undefined,
        checkAt: createNow
          ? sql`clock_timestamp()+interval '30 seconds'`
          : null,
        revision: sql`${renewals.revision}+1`,
      })
      .where(
        and(eq(renewals.id, intent.id), eq(renewals.revision, intent.revision)),
      )
      .returning();
    if (!next) throw new PaymentUnavailable();
    return next;
  });
}

type Handoff = NonNullable<Awaited<ReturnType<typeof pendingChange>>>;

function previousTerms(period: Period | Handoff, policy: Policy) {
  const old = period.previous;
  if (!old) return;
  const purchase = old.quote.terms.purchase;
  if (
    old.renewal.state === "review" ||
    old.quote.ownerId !== old.renewal.ownerId ||
    old.order.state !== "granted" ||
    purchase.kind !== "plan" ||
    ("quote" in period &&
      !period.renewal?.nextPlan &&
      ((old.renewal.nextPlan ?? purchase.plan) !==
        period.quote.terms.currentPlan ||
        old.renewal.startsOn > period.periodEnd.slice(0, 10)))
  )
    return;

  // Cancellation uses the original terms. A rate card change must not
  // strand a previously authorized collector.
  const { checkout } = policy;
  if (
    !checkout ||
    old.order.merchantId !== checkout.merchantId ||
    old.order.mode !== checkout.mode ||
    !old.quote.providerPlanId ||
    !purchase.renewalCycles
  )
    return;
  return {
    ...old,
    renewalId: old.renewal.id,
    offer: {
      planId: old.renewal.downgrade?.planId ?? old.quote.providerPlanId,
    },
  };
}

function stopped(observed: ProviderSubscription) {
  return observed.status === "cancelled" || observed.status === "expired";
}

const replaceRenewal = Effect.fn("replaceRenewal")(function* (
  provider: Provider,
  policy: Policy,
  period: Period | Handoff,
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

  // A payment may have raced the cancellation during an outage. Stop
  // future cycles, leaving any charge for independent reconciliation.
  let observed = yield* provider.fetchSubscription(id);
  // Read the clock after the provider. A request sent just before the
  // boundary can return an already active subscription.
  const collecting =
    previous.startsOn < intent.startsOn ||
    (intent.nextPlan !== null &&
      (observed.status === "active" || !!observed.paid_count) &&
      (yield* store(() =>
        database.transaction((tx) => currentMonth(tx, intent.ownerId)),
      )) >= intent.startsOn);
  const matches = collecting ? matchesMandate : matchesSubscription;
  if (observed.id !== id || !matches(terms, previous, observed)) {
    return yield* review();
  }
  if (!stopped(observed)) {
    if (
      previous.state === "cancelled" ||
      (!(collecting && observed.status === "active") &&
        !["authenticated", "created"].includes(observed.status))
    ) {
      return yield* review();
    }
    previous = yield* store(() =>
      advanceHandoff(intent, previous, policy, "cancel", id),
    );
    yield* provider.cancelSubscription(id);
    // Don't release the new Checkout based on an acknowledgement alone.
    observed = yield* provider.fetchSubscription(id);
    if (!matches(terms, previous, observed) || !stopped(observed)) {
      return yield* new PaymentUnavailable();
    }
  }
  const next = yield* store(() =>
    advanceHandoff(intent, previous, policy, "confirmed", id),
  );
  if (!("offer" in period)) return next;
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
    const { ownerId, id: quoteId } = intent;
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
        events.some(({ event }) =>
          [
            "subscription.cancelled",
            "subscription.halted",
            "subscription.revoked",
            "subscription.paused",
            "subscription.expired",
          ].includes(event),
        )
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
              ? sql`least(clock_timestamp()+interval '6 hours',
                  ${renewals.startsOn}::timestamp at time zone 'UTC')`
              : null,
        revision: sql`${renewals.revision} + 1`,
      })
      .where(
        and(eq(renewals.id, quoteId), eq(renewals.revision, intent.revision)),
      )
      .returning();
    return saved;
  });
}

const checkPrevious = Effect.fn("checkPrevious")(function* (
  provider: Provider,
  policy: Policy,
  period: Period,
  intent: Renewal,
) {
  if (period.previous && period.previous.renewal.nextPlan !== "Free") {
    const previous = previousTerms(period, policy);
    if (!previous) return yield* new PaymentRejected();
    const old = previous.renewal;
    if (
      !old.subscriptionId ||
      old.replacedBy !== intent.id ||
      old.state !== "cancelled"
    ) {
      return yield* new PaymentRejected();
    }
    const prior = yield* provider.fetchSubscription(old.subscriptionId);
    const matches =
      old.startsOn < intent.startsOn ? matchesMandate : matchesSubscription;
    if (!stopped(prior) || !matches(previous, old, prior)) {
      return yield* store(() => advanceHandoff(intent, old, policy, "review"));
    }
  }
});

const verifyRenewal = Effect.fn("verifyRenewal")(function* (
  provider: Provider,
  policy: Policy,
  period: Period,
  intent: Renewal,
  id: string,
) {
  const observed = yield* provider.fetchSubscription(id);
  if (observed.id !== id) return yield* new PaymentUnavailable();
  const review = yield* checkPrevious(provider, policy, period, intent);
  if (review) return review;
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
  if (paid.renewal?.state === "ready") {
    const review = yield* checkPrevious(provider, policy, paid, paid.renewal);
    if (review) return yield* new PaymentRejected();
  }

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
  if (!reply) {
    const pending = yield* store(() =>
      database.transaction((tx) => pendingChange(tx, ownerId, quoteId)),
    );
    if (pending) {
      const next = yield* replaceRenewal(
        provider,
        policy,
        pending,
        pending.renewal,
      );
      return next?.state;
    }
  }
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
  if (
    intent.state === "review" ||
    intent.state === "cancelled" ||
    intent.state === "ready"
  ) {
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
          and(eq(renewals.id, quoteId), eq(renewals.revision, intent.revision)),
        ),
    );
    return "review";
  }
  const saved = yield* verifyRenewal(provider, policy, period, intent, id);
  return saved?.state;
});

export const schedulePlanChange = Effect.fn("schedulePlanChange")(function* (
  ownerId: string,
  key: string,
) {
  const policy = yield* billingPolicy();
  const intent = yield* store(() =>
    database.transaction(async (tx) => {
      const account = await readQuoteAccount(tx, ownerId);
      const paid = await paidPeriod(tx, ownerId, account);
      if (!paid) throw new PaymentRejected();
      const slot = paid.renewal ?? paid.previous?.renewal;
      if (slot?.changeKey === key) return slot;
      const options = changeOptions(paid, policy.card, policy.checkout);
      const downgrade =
        options.downgrade?.key === key ? options.downgrade.terms : undefined;
      if (!downgrade && options.cancelKey !== key) throw new PaymentRejected();
      const id = randomUUID();
      if (slot) await retire(tx, slot, id);
      const stop = slot && slot.state !== "cancelled" && slot.state !== "ready";
      const [saved] = await tx
        .insert(renewals)
        .values({
          id,
          ownerId,
          quoteId: paid.quote.quoteId,
          startsOn: paid.periodEnd.slice(0, 10),
          changeKey: key,
          nextPlan: downgrade ? "Starter" : "Free",
          downgrade,
          state: stop ? "replacing" : downgrade ? "ready" : "cancelled",
          checkAt: stop ? sql`clock_timestamp()+interval '30 seconds'` : null,
        })
        .returning();
      if (!saved) throw new PaymentUnavailable();
      if ((await currentMonth(tx, ownerId)) !== paid.monthStart) {
        throw new PaymentRejected();
      }
      return saved;
    }),
  );
  if (intent.state === "replacing") {
    // The request is durable. A lost reply leaves reconciliation due.
    yield* checkRenewal(ownerId, intent.id).pipe(Effect.ignore);
  }
});

// A create may have reached the provider just as Checkout closed. Never
// open it again. Bind only a matching identity for charge reconciliation.
const closeAuthorization = Effect.fn("closeAuthorization")(function* (
  provider: Provider,
  terms: Terms,
  intent: Renewal,
) {
  if (!intent.downgrade) return;
  const id =
    intent.subscriptionId ??
    (yield* provider.findSubscription(
      { ...terms, renewalId: intent.id },
      intent.downgrade,
      Math.floor(intent.requestedAt.getTime() / 1000),
    ));
  if (!id) return;
  const observed =
    id === "review" ? undefined : yield* provider.fetchSubscription(id);
  const verified =
    observed && observed.id === id && matchesMandate(terms, intent, observed);
  // An unexpected active mandate or a conflicting binding needs review.
  // An expired authorization cannot grant compute or authorize a retry.
  yield* store(() =>
    database
      .update(renewals)
      .set({
        state: verified && stopped(observed) ? "cancelled" : "review",
        subscriptionId: verified ? id : intent.subscriptionId,
        checkAt: null,
        revision: sql`${renewals.revision}+1`,
      })
      .where(
        and(
          eq(renewals.id, intent.id),
          eq(renewals.revision, intent.revision),
          isNull(renewals.replacedBy),
        ),
      ),
  );
});

// After the boundary, the original Order is no longer this month's
// purchase. Reconcile its saved mandate directly, without reopening Checkout.
const checkCollection = Effect.fn("checkCollection")(function* (
  provider: Provider,
  terms: Terms,
  intent: Renewal,
) {
  const { ownerId, subscriptionId } = intent;
  if (!subscriptionId) return;
  const month = yield* store(() =>
    database.transaction(async (tx) => {
      const account = await lockAccountPlan(tx, ownerId);
      return account.monthStart;
    }),
  );
  if (!month || month < intent.startsOn) return;

  const observed = yield* provider.fetchSubscription(subscriptionId);
  const valid = matchesCollection(terms, intent, observed);
  const active =
    valid &&
    ["authenticated", "pending", "active", "completed", "halted"].includes(
      observed.status,
    );
  const end = DateTime.add(DateTime.makeUnsafe(intent.startsOn), {
    months: observed.total_count,
  });
  const finished = valid && DateTime.formatIsoDateUtc(end) <= month;
  const saved = yield* store(() =>
    database.transaction(async (tx) => {
      await tx
        .select({ owner: accounts.ownerId })
        .from(accounts)
        .where(eq(accounts.ownerId, ownerId))
        .for("update");
      const [updated] = await tx
        .update(renewals)
        .set({
          state: active
            ? "authorized"
            : valid && stopped(observed)
              ? "cancelled"
              : "review",
          checkAt:
            active && !finished
              ? sql`least(clock_timestamp()+interval '6 hours',
            (date_trunc('month', clock_timestamp() at time zone 'UTC') + interval '1 month') at time zone 'UTC')`
              : null,
          revision: sql`${renewals.revision}+1`,
        })
        .where(
          and(
            eq(renewals.id, intent.id),
            eq(renewals.revision, intent.revision),
            isNull(renewals.replacedBy),
          ),
        )
        .returning();
      if (!updated) return false;
      if (!active || observed.status === "halted") {
        await endGrace(tx, ownerId, month);
      }
      return true;
    }),
  );
  if (!saved || !active || finished || !observed.paid_count) return;

  // A missed subscription.charged delivery can be recovered from the
  // subscription's own invoices. This only queues the usual full check.
  const invoice = yield* provider.findInvoice(subscriptionId, {
    billingStart: DateTime.toEpochSeconds(DateTime.makeUnsafe(month)),
  });
  if (
    !invoice ||
    invoice.subscription_id !== subscriptionId ||
    !invoice.payment_id ||
    !invoice.order_id ||
    invoice.currency !== "INR"
  )
    return;
  const candidate = {
    merchantId: terms.order.merchantId,
    mode: terms.order.mode,
    subscriptionId,
    paymentId: invoice.payment_id,
    orderId: invoice.order_id,
    amount: invoice.amount,
    checkAt: sql`clock_timestamp()`,
  };
  yield* store(() =>
    database.insert(charges).values(candidate).onConflictDoNothing(),
  );
});

export const recoverRenewals = Effect.fn("recoverRenewals")(function* () {
  const { checkout } = yield* billingPolicy();
  if (!checkout) return;
  const due = yield* store(() =>
    database.transaction(async (tx) => {
      const rows = await tx
        .select({
          intent: renewals,
          quote: quotes,
          order: orders,
          ended: sql<boolean>`${renewals.startsOn} <= (clock_timestamp() at time zone 'UTC')::date`,
        })
        .from(renewals)
        .innerJoin(quotes, eq(quotes.quoteId, renewals.quoteId))
        .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
        .where(
          and(
            eq(orders.merchantId, checkout.merchantId),
            eq(orders.mode, checkout.mode),
            eq(orders.state, "granted"),
            isNull(renewals.replacedBy),
            or(
              eq(renewals.state, "authorized"),
              and(
                eq(renewals.state, "replacing"),
                sql`${renewals.nextPlan} is not null`,
              ),
              and(
                eq(renewals.nextPlan, "Starter"),
                inArray(renewals.state, ["pending", "unknown"]),
              ),
              gt(
                renewals.startsOn,
                sql`(clock_timestamp() at time zone 'UTC')::date`,
              ),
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
          .where(eq(renewals.id, row.intent.id));
      }
      return rows;
    }),
  );
  yield* Effect.forEach(
    due,
    ({ intent, order, quote, ended }) => {
      if (ended && intent.state === "authorized") {
        return razorpay(checkout).pipe(
          Effect.flatMap((provider) =>
            checkCollection(provider, { order, quote }, intent),
          ),
          Effect.ignore,
        );
      }
      if (ended && intent.downgrade && intent.state !== "replacing") {
        return razorpay(checkout).pipe(
          Effect.flatMap((provider) =>
            closeAuthorization(provider, { order, quote }, intent),
          ),
          Effect.ignore,
        );
      }
      return checkRenewal(intent.ownerId, intent.id).pipe(Effect.ignore);
    },
    { concurrency: 4, discard: true },
  );
});
