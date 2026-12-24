import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type { AccountQuotes, PaymentOrders } from "@repo/database/schema";

export type Intent = {
  quote: typeof AccountQuotes.$inferSelect;
  order: typeof PaymentOrders.$inferSelect;
};

export class PaymentUnavailable extends Schema.TaggedError<PaymentUnavailable>()(
  "PaymentUnavailable",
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

function binding({ quote, order }: Intent) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        order.merchantId,
        order.mode,
        quote.ownerId,
        quote.quoteId,
      ]),
    )
    .digest("hex");
}

export type ProviderOrder = typeof order.Type;
export type ProviderPayment = typeof payment.Type;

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

export const razorpay = Effect.fn("razorpay")(function* (
  mode: "test" | "live",
) {
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  const endpoint = process.env.RAZORPAY_API_URL ?? "https://api.razorpay.com";
  const local =
    mode === "test" && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(endpoint);
  if (
    !key?.startsWith("rzp_" + mode + "_") ||
    !secret ||
    (!local && endpoint !== "https://api.razorpay.com")
  ) {
    return yield* new PaymentUnavailable();
  }

  const authorize = HttpClientRequest.basicAuth(key, secret);

  function send<A>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, unknown>,
  ) {
    return request.pipe(
      HttpClientRequest.prependUrl(endpoint + "/v1"),
      authorize,
      HttpClient.execute,
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        cache: "no-store",
      }),
      Effect.timeout("5 seconds"),
      Effect.mapError(() => new PaymentUnavailable()),
    );
  }
  return {
    key,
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
