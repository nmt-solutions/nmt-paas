import "server-only";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { and, eq, gt, isNull, lte, sql } from "@repo/database/drizzle-orm";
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
  binding,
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

function matchesSubscription(
  period: Period,
  intent: Renewal,
  observed: ProviderSubscription,
) {
  const { order, offer } = period;
  return (
    (!intent.subscriptionId || observed.id === intent.subscriptionId) &&
    observed.notes.binding === binding(period) &&
    observed.notes.mode === order.mode &&
    (observed.mode === undefined || observed.mode === order.mode) &&
    (observed.account_id === undefined ||
      observed.account_id === order.merchantId) &&
    observed.plan_id === offer.planId &&
    observed.quantity === 1 &&
    observed.total_count === offer.cycles &&
    observed.start_at === offer.start &&
    observed.expire_by === offer.start &&
    observed.created_at >= Math.floor(intent.requestedAt.getTime() / 1000) &&
    observed.created_at < offer.start &&
    !observed.addons?.length &&
    !observed.paid_count &&
    !observed.has_scheduled_changes &&
    !observed.offer_id
  );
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
    const [intent] = await tx
      .insert(renewals)
      .values({
        ownerId,
        quoteId,
        startsOn: period.quote.terms.periodEnd.slice(0, 10),
        state: "unknown",
        requestedAt: sql`clock_timestamp()`,
        checkAt: sql`clock_timestamp()+interval '30 seconds'`,
      })
      .returning();
    if (!intent) throw new PaymentUnavailable();
    return { period, intent };
  });
}

function subscriptionState(
  period: Period,
  intent: Renewal,
  observed: ProviderSubscription,
): Renewal["state"] {
  if (observed.status === "cancelled" || observed.status === "expired") {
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
  const observed = intent.subscriptionId
    ? yield* provider.fetchSubscription(intent.subscriptionId)
    : yield* provider.createSubscription(period, period.offer);
  const source = intent.subscriptionId ? "fetch" : "create";
  const saved = yield* store(() => record(intent, policy, observed, source));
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
  const observed = yield* provider.fetchSubscription(id);
  if (observed.id !== id) return yield* new PaymentUnavailable();
  const saved = yield* store(() => record(intent, policy, observed, "fetch"));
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
