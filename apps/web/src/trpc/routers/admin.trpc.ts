import z from "zod";
import * as Effect from "effect/Effect";
import { TRPCError } from "@trpc/server";
import * as Schema from "effect/Schema";
import { TargetSelection } from "@repo/api-sdk/models/initialization";
import {
  initialize,
  listTargets,
  type InitializationError,
} from "@/services/initialization";
import { TargetStore } from "@/services/initialization-store";
import cpApiClient from "@/services/cp-api-client";
import { authorizedProdcedure, createTRPCRouter } from "../init";

const resource = z.enum(["containers", "images", "volumes"]);

function run<A>(
  program: Effect.Effect<A, InitializationError, TargetStore>,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(TargetStore.layer),
      Effect.mapError(
        () =>
          new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Check the registered target and reload its status.",
          }),
      ),
    ),
    { signal },
  );
}

export const adminRouter = createTRPCRouter({
  targets: authorizedProdcedure("admin").query(({ signal }) =>
    run(listTargets(), signal),
  ),
  initialize: authorizedProdcedure("admin")
    .input(
      Schema.toStandardSchemaV1(TargetSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ input, ctx, signal }) =>
      run(initialize(input.targetId, ctx.userInfo.user.id), signal),
    ),
  host: authorizedProdcedure("admin").query(() => cpApiClient.getAdminHost()),
  resources: authorizedProdcedure("admin")
    .input(z.object({ resource }))
    .query(({ input }) => cpApiClient.getDockerResources(input.resource)),
  deleteResource: authorizedProdcedure("admin")
    .input(z.object({ resource, id: z.string().min(1) }))
    .mutation(({ input }) =>
      cpApiClient.deleteDockerResource(input.resource, input.id),
    ),
});
