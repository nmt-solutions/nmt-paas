import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { accountPlan } from "@/services/account";
import { plansOnly } from "@/config/billing-policy";
import { ownerNotices } from "@/services/owner-notices";
import { beginCheckout, checkPayment, Checkout } from "@/services/payments";
import {
  beginRenewal,
  checkRenewal,
  schedulePlanChange,
} from "@/services/renewals";
import { accountQuotes, QuoteSelection } from "@/services/account-quotes";
import { authenticatedProcedure, createTRPCRouter } from "../init";

function review(
  ownerId: string,
  signal: AbortSignal | undefined,
  selection?: typeof QuoteSelection.Type,
) {
  return Effect.runPromise(
    accountQuotes(ownerId, selection).pipe(
      Effect.mapError((error) =>
        error._tag === "OfferChanged"
          ? new TRPCError({
              code: "CONFLICT",
              message: "Offers changed. Refresh Account and try again.",
            })
          : new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Quotes are unavailable.",
            }),
      ),
    ),
    { signal },
  );
}

const billingProcedure = authenticatedProcedure.use(({ next }) => {
  if (plansOnly) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Payments are unavailable.",
    });
  }

  return next();
});

const renewalProcedure = billingProcedure.input(
  Schema.toStandardSchemaV1(Checkout, {
    parseOptions: { onExcessProperty: "error" },
  }),
);

function renewalResult<A, E>(
  result: Effect.Effect<A, E>,
  signal: AbortSignal | undefined,
) {
  return Effect.runPromise(
    result.pipe(
      Effect.mapError(
        () =>
          new TRPCError({
            code: "CONFLICT",
            message: "Renewal unavailable. Check your renewal status.",
          }),
      ),
    ),
    { signal },
  );
}

export const accountRouter = createTRPCRouter({
  notices: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({
          before: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
        }),
        { parseOptions: { onExcessProperty: "error" } },
      ),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        ownerNotices(ctx.userInfo.user.id, input.before).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "Notifications unavailable.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  schedulePlanChange: billingProcedure
    .input(
      Schema.toStandardSchemaV1(QuoteSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      renewalResult(
        schedulePlanChange(ctx.userInfo.user.id, input.offerKey),
        signal,
      ),
    ),
  beginRenewal: renewalProcedure.mutation(({ ctx, input, signal }) =>
    renewalResult(beginRenewal(ctx.userInfo.user.id, input.quoteId), signal),
  ),
  checkRenewal: renewalProcedure.mutation(({ ctx, input, signal }) =>
    renewalResult(checkRenewal(ctx.userInfo.user.id, input.quoteId), signal),
  ),
  checkout: billingProcedure
    .input(
      Schema.toStandardSchemaV1(Checkout, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        beginCheckout(ctx.userInfo.user.id, input.quoteId).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "CONFLICT",
                message:
                  "Checkout unavailable. Check payment status before trying again.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  checkPayment: billingProcedure
    .input(
      Schema.toStandardSchemaV1(Checkout, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        checkPayment(ctx.userInfo.user.id, input.quoteId).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "CONFLICT",
                message: "Payment check unavailable. Try again shortly.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  billing: billingProcedure
    .input(Schema.toStandardSchemaV1(Schema.Undefined))
    .query(({ ctx, signal }) => review(ctx.userInfo.user.id, signal)),
  createQuote: billingProcedure
    .input(
      Schema.toStandardSchemaV1(QuoteSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      review(ctx.userInfo.user.id, signal, input),
    ),
  plan: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(Schema.Undefined))
    .query(({ ctx, signal }) =>
      Effect.runPromise(
        accountPlan(ctx.userInfo.user.id).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "Account details are unavailable.",
              }),
          ),
        ),
        { signal },
      ),
    ),
});
