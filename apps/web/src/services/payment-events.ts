import "server-only";
import { createHash } from "node:crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, ne, sql } from "@repo/database/drizzle-orm";
import {
  AccountQuotes as quotes,
  PaymentInbox as inbox,
  PaymentOrders as orders,
  RenewalCharges as charges,
  RenewalIntents as renewals,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { billingPolicy } from "./account-quotes";
import { lockAccountPlan } from "./account";
import { endGrace } from "./renewal-grace";
import { orderId, paymentId, signedBy, subscriptionId } from "./razorpay";

class InvalidDelivery extends Schema.TaggedError<InvalidDelivery>()(
  "InvalidPaymentDelivery",
  { status: Schema.Int },
) {}

const envelope = Schema.Struct({
  entity: Schema.Literal("event"),
  account_id: Schema.String,
  event: Schema.String,
  created_at: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThan(253402300800),
  ),
  mode: Schema.optionalKey(Schema.String),
  payload: Schema.Unknown,
});
const linkedPayment = Schema.Struct({
  entity: Schema.Struct({ payment_id: paymentId }),
});
const delivery = Schema.Struct({
  refund: Schema.optionalKey(linkedPayment),
  dispute: Schema.optionalKey(linkedPayment),
  payment: Schema.Struct({
    entity: Schema.Struct({
      entity: Schema.Literal("payment"),
      id: paymentId,
      order_id: Schema.NullOr(orderId),
      currency: Schema.Literal("INR"),
      amount: Schema.Int.check(Schema.isGreaterThan(0)),
      status: Schema.String,
      captured: Schema.Boolean,
      mode: Schema.optionalKey(Schema.String),
    }),
  }),
});
const eventPattern =
  /^(?:order\.paid|payment\.(?:authorized|captured|failed))$/;
const subscriptionEvent = Schema.Struct({
  subscription: Schema.Struct({
    entity: Schema.Struct({
      entity: Schema.Literal("subscription"),
      id: subscriptionId,
      mode: Schema.optionalKey(Schema.String),
    }),
  }),
});

const routing = Effect.fn("paymentEventRouting")(function* (
  body: typeof envelope.Type,
  mode: string,
) {
  if (body.event.startsWith("subscription.")) {
    if (
      !Schema.is(Schema.Struct({ subscription: Schema.Unknown }))(body.payload)
    )
      return;
    const payload = yield* Schema.decodeUnknownEffect(subscriptionEvent)(
      body.payload,
    ).pipe(Effect.mapError(() => new InvalidDelivery({ status: 400 })));
    const { entity } = payload.subscription;
    if (entity.mode !== undefined && entity.mode !== mode)
      return yield* new InvalidDelivery({ status: 400 });
    if (body.event !== "subscription.charged") {
      return { subscriptionId: entity.id };
    }
    const {
      payment: { entity: payment },
    } = yield* Schema.decodeUnknownEffect(delivery)(body.payload).pipe(
      Effect.mapError(() => new InvalidDelivery({ status: 400 })),
    );
    if (
      !payment.order_id ||
      !payment.captured ||
      payment.status !== "captured" ||
      (payment.mode !== undefined && payment.mode !== mode)
    ) {
      return yield* new InvalidDelivery({ status: 400 });
    }
    return {
      subscriptionId: entity.id,
      charge: {
        paymentId: payment.id,
        orderId: payment.order_id,
        amount: payment.amount,
      },
    };
  }
  const refund = body.event.startsWith("refund.");
  const dispute = body.event.startsWith("payment.dispute.");
  if (!eventPattern.test(body.event) && !refund && !dispute) return;
  const {
    payment: { entity: payment },
    refund: refundData,
    dispute: disputeData,
  } = yield* Schema.decodeUnknownEffect(delivery)(body.payload).pipe(
    Effect.mapError(() => new InvalidDelivery({ status: 400 })),
  );
  if (
    (!payment.order_id && !refund && !dispute) ||
    (refund && refundData?.entity.payment_id !== payment.id) ||
    (dispute && disputeData?.entity.payment_id !== payment.id) ||
    (payment.mode !== undefined && payment.mode !== mode) ||
    ((body.event === "order.paid" || body.event === "payment.captured") &&
      (!payment.captured || payment.status !== "captured"))
  )
    return yield* new InvalidDelivery({ status: 400 });
  return {
    orderId: payment.order_id,
    paymentId: payment.id,
    amount: payment.amount,
  };
});

async function readBytes(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidDelivery({ status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) throw new InvalidDelivery({ status: 413 });
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel();
  }
}

export const acceptPaymentEvent = Effect.fn("acceptPaymentEvent")(
  function* (request: Request) {
    const { checkout } = yield* billingPolicy();
    if (!checkout) return 503;
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return 503;
    const bytes = yield* Effect.tryPromise({
      try: () => readBytes(request),
      catch: (cause) =>
        cause instanceof InvalidDelivery
          ? cause
          : new InvalidDelivery({ status: 400 }),
    });
    if (!signedBy(bytes, request.headers.get("x-razorpay-signature"), secret)) {
      return 401;
    }

    const eventId = request.headers.get("x-razorpay-event-id");
    if (!eventId || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId)) return 400;
    const body = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(envelope),
    )(bytes.toString("utf8")).pipe(
      Effect.mapError(() => new InvalidDelivery({ status: 400 })),
    );
    const { mode, merchantId } = checkout;
    if (
      body.account_id !== merchantId ||
      (body.mode !== undefined && body.mode !== mode)
    ) {
      return 400;
    }

    const route = yield* routing(body, mode);
    if (!route) return 204;
    const digest = createHash("sha256").update(bytes).digest("hex");
    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          // Coordinate unbound deliveries with the payment claim as well as
          // the Order row. A dispute can arrive without an order_id.
          const target =
            route.charge?.paymentId ?? route.subscriptionId ?? route.paymentId;
          await tx.execute(
            sql`select pg_advisory_xact_lock(9601,hashtext(${target}))`,
          );
          const [saved] = await tx
            .insert(inbox)
            .values({
              mode,
              merchantId,
              eventId,
              digest,
              event: body.event,
              ...(route.subscriptionId !== undefined
                ? { subscriptionId: route.subscriptionId }
                : route),
              eventTime: DateTime.toDateUtc(
                DateTime.makeUnsafe(body.created_at * 1000),
              ),
            })
            .onConflictDoNothing()
            .returning({ id: inbox.eventId });
          if (!saved) {
            const [prior] = await tx
              .select({ digest: inbox.digest })
              .from(inbox)
              .where(
                and(
                  eq(inbox.mode, mode),
                  eq(inbox.merchantId, merchantId),
                  eq(inbox.eventId, eventId),
                ),
              );
            return prior?.digest === digest ? 202 : 409;
          }
          if (route.subscriptionId !== undefined) {
            // Serialize loss of eligibility with the grant, reservations and
            // settlement. Take the account before locking its mandate.
            await tx
              .select({ owner: accounts.ownerId })
              .from(accounts)
              .innerJoin(renewals, eq(renewals.ownerId, accounts.ownerId))
              .where(eq(renewals.subscriptionId, route.subscriptionId))
              .for("update", { of: accounts });
            if (route.charge) {
              const { paymentId, amount, orderId } = route.charge;
              const [charge] = await tx
                .insert(charges)
                .values({
                  merchantId,
                  mode,
                  subscriptionId: route.subscriptionId,
                  paymentId,
                  amount,
                  orderId,
                  checkAt: sql`clock_timestamp()`,
                })
                .onConflictDoNothing()
                .returning();
              if (!charge) {
                const [prior] = await tx
                  .select()
                  .from(charges)
                  .where(eq(charges.paymentId, paymentId));
                if (
                  !prior ||
                  prior.subscriptionId !== route.subscriptionId ||
                  prior.amount !== amount ||
                  prior.orderId !== orderId ||
                  prior.mode !== mode ||
                  prior.merchantId !== merchantId
                ) {
                  throw new InvalidDelivery({ status: 409 });
                }
              }
              return 202;
            }
            // Fence every older read. Only a fresh authenticated fetch can
            // establish consent, even when the delivery says authenticated.
            const [intent] = await tx
              .select({ renewal: renewals })
              .from(renewals)
              .innerJoin(orders, eq(orders.quoteId, renewals.quoteId))
              .where(
                and(
                  eq(renewals.subscriptionId, route.subscriptionId),
                  eq(orders.mode, mode),
                  eq(orders.merchantId, merchantId),
                ),
              )
              .for("update", { of: renewals });
            if (
              intent &&
              !["review", "cancelled"].includes(intent.renewal.state)
            ) {
              // A halt ends provisional cover. Keep the binding so a later
              // paid invoice can still be verified against this same mandate.
              const halt = body.event === "subscription.halted";
              const { renewal } = intent;
              let haltedPeriod = false;
              if (
                halt &&
                renewal.state === "authorized" &&
                !renewal.replacedBy
              ) {
                const { monthStart } = await lockAccountPlan(
                  tx,
                  renewal.ownerId,
                );
                if (monthStart && monthStart >= renewal.startsOn) {
                  await endGrace(tx, renewal.ownerId, monthStart);
                  haltedPeriod = true;
                }
              }
              const stop =
                (halt && !haltedPeriod) ||
                [
                  "subscription.revoked",
                  "subscription.paused",
                  "subscription.expired",
                ].includes(body.event);
              await tx
                .update(renewals)
                .set({
                  checkAt: stop ? null : sql`clock_timestamp()`,
                  revision: sql`${renewals.revision}+1`,
                  state: stop
                    ? "review"
                    : body.event === "subscription.cancelled"
                      ? "unknown"
                      : undefined,
                })
                .where(eq(renewals.id, intent.renewal.id));
            }
            return 202;
          }
          if (
            body.event.startsWith("refund.") ||
            body.event.startsWith("payment.dispute.")
          ) {
            await tx
              .select({ owner: accounts.ownerId })
              .from(accounts)
              .where(
                sql`${accounts.ownerId} in (
                select q."ownerId" from "PaymentOrders" o
                  join "AccountQuotes" q using ("quoteId")
                  where o."paymentId" = ${route.paymentId}
                union
                select r."ownerId" from "RenewalCharges" c
                  join "RenewalIntents" r using ("subscriptionId")
                  where c."paymentId" = ${route.paymentId}
              )`,
              )
              .orderBy(accounts.ownerId)
              .for("update");
            await tx
              .update(charges)
              .set({
                checkAt: sql`clock_timestamp()`,
                revision: sql`${charges.revision}+1`,
              })
              .where(
                and(
                  eq(charges.paymentId, route.paymentId),
                  eq(charges.mode, mode),
                  eq(charges.merchantId, merchantId),
                  ne(charges.state, "refunded"),
                  ne(charges.state, "review"),
                ),
              );
          }
          const [match] = await tx
            .select({
              terms: quotes.terms,
              issued: quotes.issuedAt,
              quoteId: quotes.quoteId,
            })
            .from(orders)
            .innerJoin(quotes, eq(orders.quoteId, quotes.quoteId))
            .where(
              and(
                route.orderId
                  ? eq(orders.orderId, route.orderId)
                  : eq(orders.paymentId, route.paymentId),
                eq(orders.merchantId, merchantId),
                eq(orders.mode, mode),
              ),
            )
            .for("update", { of: orders });
          // A webhook can beat the create response. Receipt recovery will
          // discover its Order and drain these events under the same lock.
          if (match) {
            if (
              match.terms.immediatePaise !== route.amount ||
              body.created_at * 1000 < match.issued.getTime()
            ) {
              throw new InvalidDelivery({ status: 400 });
            }
            await tx
              .update(orders)
              .set({ checkAt: sql`clock_timestamp()` })
              .where(eq(orders.quoteId, match.quoteId));
          }
          return 202;
        }),
      catch: (cause) =>
        cause instanceof InvalidDelivery
          ? cause
          : new InvalidDelivery({ status: 503 }),
    });
  },
  Effect.catch((error) => Effect.succeed(error.status)),
);
