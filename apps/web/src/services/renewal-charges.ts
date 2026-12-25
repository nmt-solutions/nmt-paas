import "server-only";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  AccountQuotes as quotes,
  MonthlyComputeGrants as grants,
  PaymentInbox as inbox,
  PaymentOrders as orders,
  RenewalCharges as charges,
  RenewalIntents as renewals,
  UserAccounts as accounts,
} from "@repo/database/schema";
import type { CheckoutBinding } from "./account-quotes";
import { currentMonth, grantExhausted } from "./account";
import { catalog, planTerms } from "./platform-catalog";
import { matchesCollection, PaymentUnavailable, razorpay } from "./razorpay";

type Charge = typeof charges.$inferSelect;
type Provider = Effect.Success<ReturnType<typeof razorpay>>;

function store<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: () => new PaymentUnavailable(),
  }).pipe(Effect.uninterruptible);
}

async function claimDue(checkout: CheckoutBinding) {
  return database.transaction(async (tx) => {
    const rows = await tx
      .select({
        charge: charges,
        renewal: renewals,
        order: orders,
        quote: quotes,
      })
      .from(charges)
      .innerJoin(renewals, eq(renewals.subscriptionId, charges.subscriptionId))
      .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
      .innerJoin(quotes, eq(quotes.quoteId, orders.quoteId))
      .where(
        and(
          eq(charges.mode, checkout.mode),
          eq(charges.merchantId, checkout.merchantId),
          eq(orders.mode, checkout.mode),
          eq(orders.merchantId, checkout.merchantId),
          lte(charges.checkAt, sql`clock_timestamp()`),
        ),
      )
      .orderBy(charges.checkAt)
      .limit(16)
      .for("update", { of: charges, skipLocked: true });
    for (const { charge } of rows) {
      await tx
        .update(charges)
        .set({
          checkAt: sql`clock_timestamp()+interval '30 seconds'`,
          revision: charge.revision + 1,
        })
        .where(eq(charges.paymentId, charge.paymentId));
    }
    return rows;
  });
}

type Claim = Awaited<ReturnType<typeof claimDue>>[number];

const readEvidence = Effect.fn("readRenewalEvidence")(function* (
  provider: Provider,
  claim: Claim,
) {
  const { charge, order, quote, renewal } = claim;
  const { purchase } = quote.terms;
  const { paymentId, subscriptionId, amount, merchantId, mode } = charge;
  const subscription = yield* provider.fetchSubscription(subscriptionId);
  if (
    order.state !== "granted" ||
    purchase.kind !== "plan" ||
    (renewal.downgrade?.amount ?? purchase.monthlyPaise) !== amount ||
    !matchesCollection(claim, renewal, subscription)
  )
    return;

  const payment = yield* provider.fetchRenewalPayment(paymentId);
  if (
    payment.id !== paymentId ||
    payment.order_id !== charge.orderId ||
    (payment.mode !== undefined && payment.mode !== mode) ||
    (payment.account_id !== undefined && payment.account_id !== merchantId) ||
    !payment.captured ||
    !["captured", "refunded"].includes(payment.status) ||
    payment.amount !== amount ||
    payment.currency !== "INR"
  )
    return;

  const invoice = yield* provider.findInvoice(subscriptionId, {
    id: payment.invoice_id,
  });
  if (!invoice) return yield* new PaymentUnavailable();
  if (
    invoice.subscription_id !== subscriptionId ||
    invoice.payment_id !== paymentId ||
    invoice.order_id !== charge.orderId ||
    invoice.status !== "paid" ||
    invoice.amount !== amount ||
    invoice.amount_paid !== amount ||
    invoice.currency !== "INR" ||
    !invoice.billing_start ||
    invoice.billing_start < subscription.start_at ||
    invoice.billing_start > payment.created_at
  )
    return;

  const start = DateTime.makeUnsafe(invoice.billing_start * 1000);
  const end = DateTime.add(DateTime.makeUnsafe(renewal.startsOn), {
    months: subscription.total_count,
  });
  const period = DateTime.formatIsoDateUtc(start);
  if (
    DateTime.toEpochSeconds(DateTime.startOf(start, "month")) !==
      invoice.billing_start ||
    invoice.billing_start >= DateTime.toEpochSeconds(end) ||
    (charge.period && charge.period !== period)
  )
    return;

  const { items } = yield* provider.fetchRefunds(paymentId);
  const [refund] = items;
  if (
    items.length > 1 ||
    (refund &&
      (refund.payment_id !== paymentId ||
        refund.amount !== amount ||
        refund.currency !== "INR" ||
        refund.status === "failed" ||
        (charge.refundId && refund.id !== charge.refundId)))
  )
    return;
  return { period, payment, refund, status: subscription.status };
});

type Evidence = Effect.Success<ReturnType<typeof readEvidence>>;

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

// The owner lock serializes settlement with admission, fallback and Orders.
// A replay can never overwrite a later purchase or extend a different month.
async function settleRenewal(tx: Transaction, claim: Claim, period: string) {
  const { charge, renewal, quote } = claim;
  const { ownerId } = renewal;
  const { purchase } = quote.terms;
  if (purchase.kind !== "plan") return false;
  const plan = renewal.nextPlan ?? purchase.plan;
  if (plan !== "Starter" && plan !== "Pro") return false;
  const terms = planTerms(plan);
  if (
    (renewal.downgrade?.monthlyCuHours ?? purchase.monthlyCuHours) !==
    terms.monthlyCuHours
  )
    return false;

  const month = await currentMonth(tx, ownerId);
  if (period > month) return false;
  const [account] = await tx
    .select()
    .from(accounts)
    .where(eq(accounts.ownerId, ownerId));
  const [grant] = await tx
    .select({
      renewalPaymentId: grants.renewalPaymentId,
      renewalState: grants.renewalState,
      includedMilliCuMs: grants.includedMilliCuMs,
      exhausted: grantExhausted,
    })
    .from(grants)
    .where(and(eq(grants.ownerId, ownerId), eq(grants.monthStart, period)))
    .for("update");
  if (grant?.renewalPaymentId)
    return grant.renewalPaymentId === charge.paymentId;
  if (
    !account?.planExpiresOn ||
    (month === period && account.planExpiresOn > period)
  )
    return false;
  if (
    grant &&
    !grant.renewalState &&
    grant.includedMilliCuMs !==
      catalog.plans.free.monthlyCuHours *
        catalog.units.oneCuHourInMilliCuMilliseconds
  )
    return false;

  const settled = {
    renewalState: "settled" as const,
    renewalPaymentId: charge.paymentId,
    includedMilliCuMs:
      terms.monthlyCuHours * catalog.units.oneCuHourInMilliCuMilliseconds,
  };
  await tx
    .insert(grants)
    .values({
      ownerId,
      monthStart: period,
      catalogVersion: catalog.catalogVersion,
      ...settled,
    })
    .onConflictDoUpdate({
      target: [grants.ownerId, grants.monthStart],
      set: {
        ...settled,
        // Don't start missed schedules or revive old reservations after an outage.
        restoredAt:
          grant?.exhausted && month === period
            ? sql`"scheduleTime"()`
            : undefined,
      },
    });
  if (month === period) {
    const end = DateTime.add(DateTime.makeUnsafe(period), { months: 1 });
    await tx
      .update(accounts)
      .set({
        plan,
        planExpiresOn: DateTime.formatIsoDateUtc(end),
      })
      .where(eq(accounts.ownerId, ownerId));
  }
  return true;
}

// Resolve the intended collection first, even if the retired one arrived first.
async function reconcile(claim: Claim, evidence: Evidence) {
  return database.transaction(async (tx) => {
    const { charge, renewal } = claim;
    const { paymentId, subscriptionId } = charge;
    await tx.execute(
      sql`select pg_advisory_xact_lock(9601,hashtext(${paymentId}))`,
    );
    await tx
      .select({ ownerId: accounts.ownerId })
      .from(accounts)
      .where(eq(accounts.ownerId, renewal.ownerId))
      .for("update");
    const [current] = await tx
      .select()
      .from(charges)
      .where(
        and(
          eq(charges.paymentId, paymentId),
          eq(charges.revision, charge.revision + 1),
        ),
      )
      .for("update");
    if (!current) return false;

    const [order] = await tx
      .select({ id: orders.quoteId })
      .from(orders)
      .where(
        or(eq(orders.paymentId, paymentId), eq(orders.orderId, charge.orderId)),
      );
    const events = await tx
      .select({ event: inbox.event })
      .from(inbox)
      .where(
        and(
          eq(inbox.paymentId, paymentId),
          eq(inbox.mode, charge.mode),
          eq(inbox.merchantId, charge.merchantId),
        ),
      );
    const adverse = events.some(
      ({ event }) =>
        event.startsWith("payment.dispute.") || event === "refund.failed",
    );
    const refundReported = events.some(({ event }) =>
      event.startsWith("refund."),
    );

    async function save(state: Charge["state"], send = false) {
      await tx
        .update(charges)
        .set({
          state,
          period: evidence?.period,
          refundId: evidence?.refund?.id,
          checkAt:
            state === "refunding"
              ? sql`clock_timestamp()+interval '30 seconds'`
              : null,
        })
        .where(eq(charges.paymentId, paymentId));
      return send;
    }

    if (!evidence || order || adverse) return save("review");
    const { period, payment, refund } = evidence;
    if (refund) {
      if (
        refund.status === "processed" &&
        payment.amount_refunded === charge.amount &&
        payment.refund_status === "full"
      )
        return save("refunded");
      return save("refunding");
    }
    // A webhook or a successful POST can precede list visibility. Keep
    // checking the existing refund without issuing another request.
    if (refundReported || charge.refundId) return save("refunding");
    if (
      payment.amount_refunded ||
      payment.refund_status ||
      payment.status !== "captured"
    )
      return save("review");

    const [intended] = await tx
      .select()
      .from(renewals)
      .where(
        and(
          eq(renewals.ownerId, renewal.ownerId),
          lte(renewals.startsOn, period),
          isNull(renewals.replacedBy),
        ),
      )
      .orderBy(sql`${renewals.startsOn} desc`)
      .limit(1)
      .for("update");
    if (!intended?.subscriptionId || intended.state !== "authorized")
      return save("review");
    const [retained] = await tx
      .select()
      .from(charges)
      .where(
        and(
          eq(charges.subscriptionId, intended.subscriptionId),
          eq(charges.period, period),
          eq(charges.state, "captured"),
          ne(charges.paymentId, paymentId),
        ),
      )
      .for("update");
    // A refund or dispute delivery invalidates the retained capture before
    // its provider read finishes. Never refund against that stale evidence.
    if (retained?.checkAt) return save("review");
    if (retained) return save("refunding", true);
    if (current.state === "refunding") return save("review");
    if (intended.subscriptionId !== subscriptionId) return save("waiting");
    // Retired collectors may already be cancelled when verifying a duplicate.
    // The collector granting this period must still be eligible.
    if (
      !["active", "pending", "completed", "halted"].includes(evidence.status)
    ) {
      return save("review");
    }
    // A dispute can commit during the network read, before the Order worker
    // gets a chance to update its saved state.
    const [source] = await tx
      .select({ state: orders.state })
      .from(orders)
      .where(
        and(
          eq(orders.quoteId, intended.quoteId),
          sql`not exists (
          select 1 from ${inbox} e
          where e."merchantId" = ${charge.merchantId} and e.mode = ${charge.mode}
            and e."paymentId" = "PaymentOrders"."paymentId"
            and (e.event like 'payment.dispute.%' or e.event like 'refund.%')
        )`,
        ),
      )
      .for("update");
    if (
      intended.id !== renewal.id ||
      source?.state !== "granted" ||
      intended.cancelRequestedAt ||
      !(await settleRenewal(tx, claim, period))
    ) {
      return save("review");
    }

    // A retired collector may have started in an earlier month. Wake only
    // charges waiting for this owner's verified invoice period.
    const retired = tx
      .select({ subscription: renewals.subscriptionId })
      .from(renewals)
      .where(
        and(
          eq(renewals.ownerId, renewal.ownerId),
          lte(renewals.startsOn, period),
          isNotNull(renewals.replacedBy),
        ),
      );
    await tx
      .update(charges)
      .set({ checkAt: sql`clock_timestamp()` })
      .where(
        and(
          inArray(charges.subscriptionId, retired),
          eq(charges.period, period),
          eq(charges.state, "waiting"),
        ),
      );
    return save("captured");
  });
}

const checkCharge = Effect.fn("checkRenewalCharge")(function* (
  provider: Provider,
  claim: Claim,
) {
  const evidence = yield* readEvidence(provider, claim);
  const send = yield* store(() => reconcile(claim, evidence));
  if (!send) return;
  const { paymentId, amount, refundKey, revision } = claim.charge;
  // The key and identical body survive timeouts. The next pass checks
  // provider refunds before any retry, even if this response was lost.
  const refund = yield* provider.refundDuplicate(paymentId, amount, refundKey);
  const valid =
    refund.payment_id === paymentId &&
    refund.amount === amount &&
    refund.currency === "INR" &&
    refund.receipt === refundKey &&
    refund.status !== "failed";
  yield* store(() =>
    database
      .update(charges)
      .set({
        refundId: valid ? refund.id : undefined,
        state: valid ? "refunding" : "review",
        checkAt: valid ? sql`clock_timestamp()` : null,
      })
      .where(
        and(
          eq(charges.paymentId, paymentId),
          eq(charges.revision, revision + 1),
        ),
      ),
  );
});

export const recoverRenewalCharges = Effect.fn("recoverRenewalCharges")(
  function* (checkout: CheckoutBinding) {
    const due = yield* store(() => claimDue(checkout));
    if (!due.length) return;
    const provider = yield* razorpay(checkout);
    yield* Effect.forEach(
      due,
      (claim) =>
        checkCharge(provider, claim).pipe(Effect.catch(() => Effect.void)),
      { concurrency: 4, discard: true },
    );
  },
);
