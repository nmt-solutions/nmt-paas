import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { accountPlan } from "@/services/account";
import { authenticatedProcedure, createTRPCRouter } from "../init";

export const accountRouter = createTRPCRouter({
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
