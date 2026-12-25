import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type {
  AccountQuotes,
  PaymentOrders,
  RenewalIntents,
} from "@repo/database/schema";
import type { CheckoutBinding, renewalOffer } from "./account-quotes";
import { catalog } from "./platform-catalog";

export type Intent = {
  renewalId?: string;
  quote: typeof AccountQuotes.$inferSelect;
  order: typeof PaymentOrders.$inferSelect;
};

export class PaymentUnavailable extends Schema.TaggedError<PaymentUnavailable>()(
  "PaymentUnavailable",
  {},
) {}

export class PaymentRejected extends Schema.TaggedError<PaymentRejected>()(
  "PaymentRejected",
  {},
) {}

export const orderId = Schema.String.check(
  Schema.isPattern(/^order_[a-zA-Z0-9]{1,64}$/),
);
const order = Schema.Struct({
  entity: Schema.Literal("order"),
  mode: Schema.optionalKey(Schema.String),
  account_id: Schema.optionalKey(Schema.String),
  id: orderId,
  amount: Schema.Int,
  amount_paid: Schema.Int,
  amount_due: Schema.Int,
  currency: Schema.String,
  receipt: Schema.String,
  status: Schema.Literals(["created", "attempted", "paid"]),
  notes: Schema.Struct({ binding: Schema.String, mode: Schema.String }),
  created_at: Schema.Int,
});

export const paymentId = Schema.String.check(
  Schema.isPattern(/^pay_[a-zA-Z0-9]{1,64}$/),
);
const payment = Schema.Struct({
  entity: Schema.Literal("payment"),
  mode: Schema.optionalKey(Schema.String),
  account_id: Schema.optionalKey(Schema.String),
  id: paymentId,
  order_id: orderId,
  status: Schema.Literals([
    "created",
    "authorized",
    "captured",
    "failed",
    "refunded",
  ]),
  amount: Schema.Int,
  currency: Schema.String,
  captured: Schema.Boolean,
  amount_refunded: Schema.Int,
  refund_status: Schema.NullOr(Schema.String),
  created_at: Schema.Int,
});
const payments = Schema.Struct({
  entity: Schema.Literal("collection"),
  count: Schema.Int,
  items: Schema.Array(payment),
}).check(Schema.makeFilter((result) => result.count === result.items.length));

export const subscriptionId = Schema.String.check(
  Schema.isPattern(/^sub_[a-zA-Z0-9]{1,64}$/),
);
const invoiceId = Schema.String.check(
  Schema.isPattern(/^inv_[a-zA-Z0-9]{1,64}$/),
);
const renewalPayment = Schema.Struct({
  ...payment.fields,
  invoice_id: invoiceId,
});
const invoice = Schema.Struct({
  entity: Schema.Literal("invoice"),
  id: invoiceId,
  subscription_id: subscriptionId,
  payment_id: Schema.NullOr(paymentId),
  order_id: Schema.NullOr(orderId),
  status: Schema.String,
  billing_start: Schema.NullOr(Schema.Int),
  currency: Schema.String,
  amount: Schema.Int,
  amount_paid: Schema.Int,
});
const invoices = Schema.Struct({
  entity: Schema.Literal("collection"),
  count: Schema.Int,
  items: Schema.Array(invoice),
}).check(Schema.makeFilter((page) => page.count === page.items.length));
const refund = Schema.Struct({
  entity: Schema.Literal("refund"),
  id: Schema.String.check(Schema.isPattern(/^rfnd_[a-zA-Z0-9]{1,64}$/)),
  payment_id: paymentId,
  amount: Schema.Int,
  currency: Schema.String,
  status: Schema.Literals(["pending", "processed", "failed"]),
  receipt: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const refunds = Schema.Struct({
  entity: Schema.Literal("collection"),
  count: Schema.Int,
  items: Schema.Array(refund),
}).check(Schema.makeFilter((page) => page.count === page.items.length));

export function binding({ quote, order, renewalId }: Intent) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        order.merchantId,
        order.mode,
        quote.ownerId,
        renewalId ?? quote.quoteId,
      ]),
    )
    .digest("hex");
}

const plan = Schema.Struct({
  entity: Schema.Literal("plan"),
  account_id: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  id: Schema.String,
  period: Schema.Literal("monthly"),
  interval: Schema.Literal(1),
  item: Schema.Struct({ amount: Schema.Int, currency: Schema.Literal("INR") }),
});
const subscription = Schema.Struct({
  entity: Schema.Literal("subscription"),
  id: subscriptionId,
  plan_id: Schema.String,
  quantity: Schema.Int,
  total_count: Schema.Int,
  start_at: Schema.Int,
  expire_by: Schema.Int,
  status: Schema.String,
  notes: Schema.Struct({ binding: Schema.String, mode: Schema.String }),
  mode: Schema.optionalKey(Schema.String),
  account_id: Schema.optionalKey(Schema.String),
  payment_method: Schema.optionalKey(Schema.NullOr(Schema.String)),
  has_scheduled_changes: Schema.optionalKey(Schema.Boolean),
  offer_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  addons: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  paid_count: Schema.optionalKey(Schema.Int),
  created_at: Schema.Int,
});
export type ProviderSubscription = typeof subscription.Type;
type RenewalOffer = NonNullable<ReturnType<typeof renewalOffer>>;
const listedSubscriptions = Schema.Struct({
  entity: Schema.Literal("collection"),
  count: Schema.Int,
  items: Schema.Array(
    Schema.Struct({ id: subscriptionId, notes: Schema.Unknown }),
  ),
}).check(Schema.makeFilter((page) => page.count === page.items.length));
const subscriptionNotes = Schema.Struct({ binding: Schema.String });

export type ProviderOrder = typeof order.Type;
export type ProviderPayment = typeof payment.Type;

// Both authorization and later charge reconciliation must identify the
// original fixed terms, even after a new rate card has been published.
export function matchesMandate(
  intent: Intent,
  renewal: typeof RenewalIntents.$inferSelect,
  observed: ProviderSubscription,
) {
  const { order, quote } = intent;
  const { purchase, periodEnd } = quote.terms;
  const start = DateTime.toEpochSeconds(DateTime.makeUnsafe(renewal.startsOn));
  return (
    purchase.kind === "plan" &&
    quote.ownerId === renewal.ownerId &&
    quote.quoteId === renewal.quoteId &&
    (renewal.downgrade
      ? renewal.downgrade.start === start &&
        renewal.startsOn >= periodEnd.slice(0, 10)
      : renewal.startsOn === periodEnd.slice(0, 10)) &&
    (!renewal.subscriptionId || observed.id === renewal.subscriptionId) &&
    observed.notes.binding === binding({ ...intent, renewalId: renewal.id }) &&
    observed.notes.mode === order.mode &&
    (observed.mode === undefined || observed.mode === order.mode) &&
    (observed.account_id === undefined ||
      observed.account_id === order.merchantId) &&
    observed.plan_id === (renewal.downgrade?.planId ?? quote.providerPlanId) &&
    observed.quantity === 1 &&
    observed.total_count ===
      (renewal.downgrade?.cycles ?? purchase.renewalCycles) &&
    observed.start_at === start &&
    observed.expire_by === start &&
    observed.created_at >= Math.floor(renewal.requestedAt.getTime() / 1000) &&
    observed.created_at < start &&
    !observed.addons?.length &&
    !observed.has_scheduled_changes &&
    !observed.offer_id
  );
}

// Consent and method limits are frozen with the original quote or the
// separately approved downgrade. Recheck them on every collection read.
export function matchesCollection(
  intent: Intent,
  renewal: typeof RenewalIntents.$inferSelect,
  observed: ProviderSubscription,
) {
  const { purchase } = intent.quote.terms;
  if (purchase.kind !== "plan" || !observed.payment_method) return false;
  const amount = renewal.downgrade?.amount ?? purchase.monthlyPaise;
  const method = observed.payment_method;
  const permitted = renewal.downgrade
    ? renewal.downgrade.methods.includes(method)
    : purchase.methods.some(
        (name) =>
          (name === "enabled-cards" && method === "card") ||
          (name === "enabled-upi-autopay" && method === "upi"),
      );
  return (
    permitted &&
    amount <= catalog.providers.billing.maximumAutomaticRenewalPaise &&
    matchesMandate(intent, renewal, observed)
  );
}

export function matchesOrder(intent: Intent, observed: ProviderOrder) {
  const { quote, order } = intent;
  return (
    (order.orderId === null || observed.id === order.orderId) &&
    (observed.mode === undefined || observed.mode === order.mode) &&
    (observed.account_id === undefined ||
      observed.account_id === order.merchantId) &&
    observed.receipt === quote.quoteId &&
    observed.currency === "INR" &&
    observed.amount === quote.terms.immediatePaise &&
    observed.notes.binding === binding(intent) &&
    observed.notes.mode === order.mode &&
    observed.created_at * 1000 >= quote.issuedAt.getTime() &&
    observed.created_at * 1000 < quote.expiresAt.getTime()
  );
}

export function signedBy(
  body: Buffer,
  signature: string | null,
  secret: string,
) {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export const razorpay = Effect.fn("razorpay")(function* ({
  mode,
  merchantId,
  loopbackPort,
}: CheckoutBinding) {
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key?.startsWith("rzp_" + mode + "_") || !secret) {
    return yield* new PaymentUnavailable();
  }

  const endpoint =
    mode === "test" && loopbackPort !== undefined
      ? `http://127.0.0.1:${loopbackPort}`
      : "https://api.razorpay.com";
  const authorize = HttpClientRequest.basicAuth(key, secret);

  function send<A>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, unknown>,
  ) {
    return request.pipe(
      HttpClientRequest.prependUrl(endpoint + "/v1"),
      authorize,
      (request) =>
        HttpClient.HttpClient.pipe(
          Effect.flatMap((client) =>
            HttpClient.withScope(client).execute(request),
          ),
        ),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        cache: "no-store",
      }),
      Effect.scoped,
      Effect.timeout("5 seconds"),
      Effect.mapError(() => new PaymentUnavailable()),
    );
  }
  return {
    key,
    verifyPlan: Effect.fn("verifyPlan")(function* (offer: RenewalOffer) {
      const observed = yield* send(
        HttpClientRequest.get("/plans/" + offer.planId),
        plan,
      );
      if (
        observed.id !== offer.planId ||
        observed.item.amount !== offer.amount ||
        (observed.mode !== undefined && observed.mode !== mode) ||
        (observed.account_id !== undefined &&
          observed.account_id !== merchantId)
      ) {
        return yield* new PaymentUnavailable();
      }
    }),
    createSubscription(intent: Intent, offer: RenewalOffer) {
      const request = HttpClientRequest.post("/subscriptions").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          plan_id: offer.planId,
          total_count: offer.cycles,
          quantity: 1,
          customer_notify: false,
          start_at: offer.start,
          expire_by: offer.start,
          notes: { binding: binding(intent), mode },
        }),
      );
      return send(request, subscription);
    },
    fetchSubscription(id: string) {
      return send(HttpClientRequest.get("/subscriptions/" + id), subscription);
    },
    cancelSubscription(id: string) {
      const request = HttpClientRequest.post(
        "/subscriptions/" + id + "/cancel",
      ).pipe(HttpClientRequest.bodyJsonUnsafe({ cancel_at_cycle_end: false }));
      return send(request, subscription);
    },
    fetchRenewalPayment(id: string) {
      return send(HttpClientRequest.get("/payments/" + id), renewalPayment);
    },
    findInvoice: Effect.fn("findInvoice")(function* (
      subscriptionId: string,
      target: { id: string } | { billingStart: number },
    ) {
      for (let skip = 0; skip < 1200; skip += 100) {
        const request = HttpClientRequest.get("/invoices").pipe(
          HttpClientRequest.setUrlParams({
            subscription_id: subscriptionId,
            skip,
            count: 100,
          }),
        );
        const page = yield* send(request, invoices);
        const match = page.items.find((item) =>
          "id" in target
            ? item.id === target.id
            : item.billing_start === target.billingStart &&
              item.status === "paid",
        );
        if (match || page.count < 100) return match;
      }
    }),
    fetchRefunds(id: string) {
      return send(
        HttpClientRequest.get("/payments/" + id + "/refunds"),
        refunds,
      );
    },
    refundDuplicate(id: string, amount: number, receipt: string) {
      const request = HttpClientRequest.post(
        "/payments/" + id + "/refund",
      ).pipe(
        HttpClientRequest.setHeader("X-Refund-Idempotency", receipt),
        HttpClientRequest.bodyJsonUnsafe({ amount, speed: "normal", receipt }),
      );
      return send(request, refund);
    },
    findSubscription: Effect.fn("findSubscription")(function* (
      intent: Intent,
      offer: Pick<RenewalOffer, "planId">,
      from: number,
    ) {
      // Razorpay has no subscription receipt lookup. Search the creation
      // window by plan, then match our opaque binding across complete pages.
      const expected = binding(intent);
      const matches = new Set<string>();
      for (let skip = 0; skip < 1000; skip += 100) {
        const request = HttpClientRequest.get("/subscriptions").pipe(
          HttpClientRequest.setUrlParams({
            plan_id: offer.planId,
            from,
            to: from + 300,
            count: 100,
            skip,
          }),
        );
        const page = yield* send(request, listedSubscriptions);
        for (const item of page.items) {
          if (
            Schema.is(subscriptionNotes)(item.notes) &&
            item.notes.binding === expected
          ) {
            matches.add(item.id);
          }
        }
        if (matches.size > 1) return "review";
        if (page.count < 100) return [...matches][0];
      }
      // Never bind a result from an incomplete scan.
      return "review";
    }),
    verifySubscription(id: string, payment: string, signature: string) {
      // Subscription Checkout signs the payment first, unlike Orders.
      return signedBy(Buffer.from(payment + "|" + id), signature, secret);
    },
    verifyCheckout(orderId: string, paymentId: string, signature: string) {
      return signedBy(
        Buffer.from(orderId + "|" + paymentId),
        signature,
        secret,
      );
    },
    byReceipt(receipt: string) {
      const request = HttpClientRequest.get("/orders").pipe(
        HttpClientRequest.setUrlParams({ receipt }),
      );
      return send(
        request,
        Schema.Struct({
          entity: Schema.Literal("collection"),
          count: Schema.Int,
          items: Schema.Array(order),
        }),
      );
    },
    fetchOrder(id: string) {
      return send(HttpClientRequest.get("/orders/" + id), order);
    },
    fetchPayments(id: string) {
      return send(
        HttpClientRequest.get("/orders/" + id + "/payments"),
        payments,
      );
    },
    create(intent: Intent) {
      const request = HttpClientRequest.post("/orders").pipe(
        HttpClientRequest.bodyJsonUnsafe({
          receipt: intent.quote.quoteId,
          amount: intent.quote.terms.immediatePaise,
          currency: "INR",
          partial_payment: false,
          notes: { binding: binding(intent), mode },
        }),
      );
      return send(request, order);
    },
  };
});
