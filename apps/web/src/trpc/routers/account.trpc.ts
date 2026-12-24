import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { accountPlan } from "@/services/account";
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

export const accountRouter = createTRPCRouter({
  billing: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(Schema.Undefined))
    .query(({ ctx, signal }) => review(ctx.userInfo.user.id, signal)),
  createQuote: authenticatedProcedure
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
