import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  desc,
  eq,
  isNull,
  lte,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  AccountQuotes as quotes,
  PaymentInbox as inbox,
  RenewalCharges as charges,
  PaymentOrders as orders,
} from "@repo/database/schema";
import { grantExtension, grantUpgrade } from "./compute-purchases";
import { billingPolicy, readQuoteAccount } from "./account-quotes";
import { checkRenewal, recoverRenewals } from "./renewals";
import { recoverRenewalCharges } from "./renewal-charges";
import {
  type ProviderOrder,
  type ProviderPayment,
  type Intent,
  orderId,
  paymentId,
  subscriptionId,
  matchesOrder,
  PaymentRejected,
  PaymentUnavailable,
  razorpay,
} from "./razorpay";

export const Checkout = Schema.Struct({
  quoteId: Schema.String.check(Schema.isUUID()),
});

export { PaymentRejected };

function store<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      cause instanceof PaymentRejected ? cause : new PaymentUnavailable(),
  });
}

export const beginCheckout = Effect.fn("beginCheckout")(function* (
  ownerId: string,
  quoteId: string,
) {
  const { checkout, offersFor } = yield* billingPolicy();
  if (!checkout) return yield* new PaymentRejected();
  const provider = yield* razorpay(checkout);
  const intent = yield* store(() =>
    database.transaction(async (tx) => {
      const account = await readQuoteAccount(tx, ownerId);
      const [quote] = await tx
        .select()
        .from(quotes)
        .where(eq(quotes.ownerId, ownerId))
        .orderBy(desc(quotes.sequence))
        .limit(1);
      const now = DateTime.toEpochMillis(account.now);
      if (
        !quote ||
        quote.quoteId !== quoteId ||
        quote.issuedAt.getTime() > now ||
        quote.expiresAt.getTime() <= now ||
        quote.terms.currency !== "INR" ||
        quote.terms.immediatePaise < 100 ||
        !Number.isSafeInteger(quote.terms.immediatePaise) ||
        !offersFor(account).some((offer) => offer.offerKey === quote.offerKey)
      ) {
        throw new PaymentRejected();
      }
      const [saved] = await tx
        .select()
        .from(orders)
        .where(eq(orders.quoteId, quoteId));
      if (saved) {
        if (
          saved.merchantId !== checkout.merchantId ||
          saved.mode !== checkout.mode ||
          (saved.state !== "pending" && saved.state !== "failed")
        ) {
          throw new PaymentRejected();
        }
        return { quote, order: saved };
      }
      const [order] = await tx
        .insert(orders)
        .values({
          quoteId,
          merchantId: checkout.merchantId,
          mode: checkout.mode,
          state: "unknown",
        })
        .returning();
      if (!order) throw new PaymentUnavailable();
      return { quote, order };
    }),
  );

  let orderId = intent.order.orderId;
  if (!orderId) {
    const created = yield* provider.create(intent);
    const valid =
      matchesOrder(intent, created) &&
      created.status === "created" &&
      created.amount_due === created.amount &&
      created.amount_paid === 0;
    const [updated] = yield* store(() =>
      database.transaction(async (tx) => {
        const account = await readQuoteAccount(tx, ownerId);
        const now = DateTime.toEpochMillis(account.now);
        let state: typeof intent.order.state = "pending";
        if (
          !valid ||
          !offersFor(account).some(
            (offer) => offer.offerKey === intent.quote.offerKey,
          )
        ) {
          state = "review";
        } else if (now >= intent.quote.expiresAt.getTime()) {
          state = "expired";
        }
        return tx
          .update(orders)
          .set({
            orderId: valid ? created.id : null,
            state,
            checkAt: state === "pending" ? undefined : null,
          })
          .where(and(eq(orders.quoteId, quoteId), eq(orders.state, "unknown")))
          .returning();
      }),
    );
    if (!updated?.orderId || updated.state !== "pending") {
      return yield* new PaymentRejected();
    }
    orderId = updated.orderId;
  }
  return {
    key: provider.key,
    orderId,
    amount: intent.quote.terms.immediatePaise,
  };
});

async function readIntent(ownerId: string, quoteId: string, db = database) {
  const [intent] = await db
    .select({ quote: quotes, order: orders })
    .from(orders)
    .innerJoin(quotes, eq(quotes.quoteId, orders.quoteId))
    .where(and(eq(quotes.ownerId, ownerId), eq(quotes.quoteId, quoteId)));
  if (!intent) throw new PaymentRejected();
  return intent;
}

type Observation = {
  orderId: string;
  observed: ProviderOrder;
  items: readonly ProviderPayment[];
  captures: readonly ProviderPayment[];
};

type OrderState = Intent["order"]["state"];
type Notification = typeof inbox.$inferSelect;
type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

// A dispute or refund fences even an older, successful in-flight read.
// Preserve any prior grant and consumption for financial review.
function reviewState(
  current: Intent["order"],
  events: Notification[],
  evidence: Observation,
): OrderState | undefined {
  const { orderId, items, captures } = evidence;
  if (
    current.state === "disputed" ||
    events.some((event) => event.event.startsWith("payment.dispute."))
  ) {
    return "disputed";
  }
  const refunded = items.some(
    (item) =>
      item.order_id === orderId &&
      (item.amount_refunded > 0 ||
        item.status === "refunded" ||
        item.refund_status !== null),
  );
  if (current.state === "refunded" || refunded) return "refunded";
  if (
    current.state === "review" ||
    events.some((event) => event.event.startsWith("refund."))
  ) {
    return "review";
  }
  if (current.grantedAt) {
    const duplicate =
      captures.some((item) => item.id !== current.paymentId) ||
      events.some(
        (event) => isCapture(event) && event.paymentId !== current.paymentId,
      );
    return duplicate ? "review" : "granted";
  }
}

function isCapture(event: Notification) {
  return event.event === "payment.captured" || event.event === "order.paid";
}

function waitingState(
  intent: Intent,
  evidence: Observation,
  now: number,
): OrderState {
  const { observed, orderId, captures, items } = evidence;
  if (!matchesOrder(intent, observed) || observed.id !== orderId)
    return "review";
  // The two GETs are separate observations. Capture may have happened
  // between them. Wait for a consistent pair before crediting the account.
  const processing =
    captures.length > 0 ||
    observed.status === "paid" ||
    items.some((item) => item.status === "authorized");
  if (now >= intent.quote.expiresAt.getTime()) {
    return processing ? "review" : "expired";
  }
  if (processing) return "authorized";
  if (items.length && items.every((item) => item.status === "failed"))
    return "failed";
  return "pending";
}

function matchesCapture(
  intent: Intent,
  evidence: Observation,
  payment: ProviderPayment,
  events: Notification[],
  now: number,
) {
  const { observed, orderId, captures } = evidence;
  const { order, quote } = intent;
  return (
    observed.id === orderId &&
    matchesOrder(intent, observed) &&
    observed.status === "paid" &&
    observed.amount_due === 0 &&
    observed.amount_paid === observed.amount &&
    captures.length === 1 &&
    payment.order_id === orderId &&
    payment.captured &&
    payment.status === "captured" &&
    payment.amount === observed.amount &&
    payment.currency === "INR" &&
    payment.amount_refunded === 0 &&
    payment.refund_status === null &&
    (payment.mode === undefined || payment.mode === order.mode) &&
    (payment.account_id === undefined ||
      payment.account_id === order.merchantId) &&
    payment.created_at >= observed.created_at &&
    payment.created_at * 1000 <= now &&
    now < quote.expiresAt.getTime() &&
    events.every(
      (event) =>
        event.amount === observed.amount &&
        (!isCapture(event) || event.paymentId === payment.id),
    )
  );
}

async function grantQuote(tx: Transaction, quote: Intent["quote"]) {
  const { ownerId, monthStart, quoteId, terms } = quote;
  const { purchase } = terms;
  if (purchase.kind === "extension") {
    await grantExtension(
      tx,
      { ownerId, monthStart, purchaseId: quoteId, cuHours: purchase.cuHours },
      purchase.carryForwardMonths,
    );
    return;
  }
  await grantUpgrade(
    tx,
    {
      ownerId,
      monthStart,
      plan: Schema.decodeUnknownSync(Schema.Literals(["Starter", "Pro"]))(
        purchase.plan,
      ),
      includedMilliCuMs: terms.totalIncludedMilliCuMs,
    },
    terms.periodEnd.slice(0, 10),
  );
}

const orderProvider = Effect.fn("orderProvider")(function* (
  order: Intent["order"],
) {
  const { checkout } = yield* billingPolicy();
  if (
    !checkout ||
    checkout.mode !== order.mode ||
    checkout.merchantId !== order.merchantId
  ) {
    return yield* new PaymentRejected();
  }
  return yield* razorpay(checkout);
});

export const checkPayment = Effect.fn("checkPayment")(function* (
  ownerId: string,
  quoteId: string,
  expectedPayment?: string,
  db: typeof database = database,
) {
  const intent = yield* store(() => readIntent(ownerId, quoteId, db));
  const { order, quote } = intent;
  const provider = yield* orderProvider(order);
  let orderId = order.orderId;
  if (!orderId) {
    if (order.state !== "unknown" && order.state !== "review")
      return order.state;
    // A create may have succeeded even after timeout or process death.
    // Never POST again. Only a unique, exact receipt may restore the binding.
    const result = yield* provider.byReceipt(quoteId);
    const [found] = result.items;
    if (
      result.count !== 1 ||
      result.items.length !== 1 ||
      !found ||
      !matchesOrder(intent, found)
    ) {
      // A missing receipt may still be propagating. Conflicting matches
      // or a receipt still missing at expiry require financial review.
      const [held] = yield* store(() =>
        db
          .update(orders)
          .set({ state: "review", checkAt: null })
          .where(
            and(
              eq(orders.quoteId, quoteId),
              eq(orders.state, "unknown"),
              result.count === 0 && result.items.length === 0
                ? sql`clock_timestamp() >= ${quote.expiresAt}::timestamptz`
                : undefined,
            ),
          )
          .returning(),
      );
      return held?.state ?? order.state;
    }
    orderId = found.id;
  }
  const observed = yield* provider.fetchOrder(orderId);
  const { items } = yield* provider.fetchPayments(orderId);
  if (
    expectedPayment &&
    !items.some(
      (item) => item.id === expectedPayment && item.order_id === orderId,
    )
  ) {
    return yield* new PaymentRejected();
  }
  const captures = items.filter(
    (item) => item.captured || item.status === "captured",
  );
  const [payment] = captures;
  if (expectedPayment && payment && payment.id !== expectedPayment) {
    return yield* new PaymentRejected();
  }

  return yield* store(() =>
    db.transaction(async (tx) => {
      // Recheck the current owner grant and order after the HTTP round trip.
      // The account lock serializes grants for this owner. Serialize payment
      // identity across owners too, so a conflict is recorded for review
      // instead of repeating a failed transaction on every sweep.
      if (payment) {
        await tx.execute(
          sql`select pg_advisory_xact_lock(9601,hashtext(${payment.id}))`,
        );
      }
      const account = await readQuoteAccount(tx, ownerId);
      const [current] = await tx
        .select()
        .from(orders)
        .where(eq(orders.quoteId, quoteId))
        .for("update");
      if (!current || (current.orderId && orderId !== current.orderId)) {
        throw new PaymentRejected();
      }

      const events = await tx
        .update(inbox)
        .set({ checkedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(inbox.mode, current.mode),
            eq(inbox.merchantId, current.merchantId),
            or(
              eq(inbox.orderId, orderId),
              payment
                ? and(isNull(inbox.orderId), eq(inbox.paymentId, payment.id))
                : undefined,
            ),
            isNull(inbox.checkedAt),
          ),
        )
        .returning();
      const evidence = { observed, orderId, captures, items };
      const settled = reviewState(current, events, evidence);
      if (settled) {
        await tx
          .update(orders)
          .set({ orderId, state: settled, checkAt: null })
          .where(eq(orders.quoteId, quoteId));
        return settled;
      }

      const now = DateTime.toEpochMillis(account.now);
      if (!payment || (captures.length === 1 && observed.status !== "paid")) {
        const state = waitingState(intent, evidence, now);
        const checkAt =
          state === "expired" || state === "review"
            ? null
            : sql`clock_timestamp()+interval '20 seconds'`;
        await tx
          .update(orders)
          .set({ orderId, state, checkAt })
          .where(eq(orders.quoteId, quoteId));
        return state;
      }

      const [prior] = await tx
        .select({ quoteId: orders.quoteId })
        .from(orders)
        .where(eq(orders.paymentId, payment.id));
      const [renewalCharge] = await tx
        .select({ id: charges.paymentId })
        .from(charges)
        .where(eq(charges.paymentId, payment.id));
      const eligible =
        account.grant?.monthStart === quote.monthStart &&
        account.grant.catalogVersion === quote.terms.grantVersion &&
        account.currentPlan === quote.terms.currentPlan &&
        account.grant.includedMilliCuMs === quote.terms.includedMilliCuMs;
      if (
        prior ||
        renewalCharge ||
        !eligible ||
        !matchesCapture(intent, evidence, payment, events, now)
      ) {
        await tx
          .update(orders)
          .set({
            state: "review",
            checkAt: null,
            orderId,
            paymentId:
              !prior && !renewalCharge && payment.order_id === orderId
                ? payment.id
                : null,
          })
          .where(eq(orders.quoteId, quoteId));
        return "review";
      }

      await grantQuote(tx, quote);
      await tx
        .update(orders)
        .set({
          state: "granted",
          checkAt: null,
          orderId,
          grantedAt: sql`clock_timestamp()`,
          paymentId: payment.id,
        })
        .where(eq(orders.quoteId, quoteId));
      return "granted";
    }),
  );
});

const replyFields = {
  ...Checkout.fields,
  razorpay_payment_id: paymentId,
  razorpay_signature: Schema.String,
};
const checkoutReply = Schema.Union([
  Schema.Struct({ ...replyFields, razorpay_order_id: orderId }),
  Schema.Struct({ ...replyFields, razorpay_subscription_id: subscriptionId }),
]);

export const confirmCheckout = Effect.fn("confirmCheckout")(function* (
  ownerId: string,
  input: unknown,
) {
  const reply = yield* Schema.decodeUnknownEffect(checkoutReply)(input, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => new PaymentRejected()));
  if ("razorpay_subscription_id" in reply) {
    return yield* checkRenewal(ownerId, reply.quoteId, reply);
  }
  const { order } = yield* store(() => readIntent(ownerId, reply.quoteId));
  const provider = yield* orderProvider(order);
  // The browser's order ID can only corroborate the server's receipt.
  if (
    order.orderId !== reply.razorpay_order_id ||
    !provider.verifyCheckout(
      order.orderId,
      reply.razorpay_payment_id,
      reply.razorpay_signature,
    )
  ) {
    return yield* new PaymentRejected();
  }
  return yield* checkPayment(ownerId, reply.quoteId, reply.razorpay_payment_id);
});

export const recoverPayments = Effect.fn("recoverPayments")(function* () {
  const { checkout } = yield* billingPolicy();
  if (!checkout) return;
  const due = yield* store(() =>
    database.transaction(async (tx) => {
      const rows = await tx
        .select({ ownerId: quotes.ownerId, quoteId: orders.quoteId })
        .from(orders)
        .innerJoin(quotes, eq(orders.quoteId, quotes.quoteId))
        .where(
          and(
            eq(orders.mode, checkout.mode),
            eq(orders.merchantId, checkout.merchantId),
            lte(orders.checkAt, sql`clock_timestamp()`),
          ),
        )
        .orderBy(orders.checkAt)
        .limit(16)
        .for("update", { of: orders, skipLocked: true });
      // Claim only the next read. A dead process cannot strand the payment.
      for (const row of rows) {
        await tx
          .update(orders)
          .set({ checkAt: sql`clock_timestamp()+interval '10 seconds'` })
          .where(eq(orders.quoteId, row.quoteId));
      }
      return rows;
    }),
  );
  yield* Effect.forEach(
    due,
    ({ ownerId, quoteId }) =>
      checkPayment(ownerId, quoteId).pipe(Effect.catch(() => Effect.void)),
    { concurrency: 4, discard: true },
  );
  yield* recoverRenewals();
  yield* recoverRenewalCharges(checkout);
});

const recovery = globalThis as typeof globalThis & {
  paymentRecovery?: boolean;
};

export async function startPaymentRecovery() {
  if (recovery.paymentRecovery) return;
  const { checkout } = await Effect.runPromise(billingPolicy());
  if (!checkout) return;
  recovery.paymentRecovery = true;
  async function check() {
    try {
      await Effect.runPromise(recoverPayments());
    } catch {
      console.warn(
        "Payment checks unavailable. Saved orders will be checked again.",
      );
    } finally {
      setTimeout(() => void check(), 2500).unref();
    }
  }
  void check();
}
