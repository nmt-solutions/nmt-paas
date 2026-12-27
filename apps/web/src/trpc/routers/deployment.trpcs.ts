import * as Layer from "effect/Layer";
import {
  authenticatedProcedure,
  createTRPCRouter,
  verificationRequired,
} from "../init";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  AppSelection,
  DeploymentReads,
} from "@/services/deployment-inspection";
import {
  deployRepository,
  DeploymentRequest,
  importLayer,
  ProjectImports,
} from "@/services/projects";
import { TRPCError } from "@trpc/server";
import {
  deploymentError,
  submissionResult,
} from "@/services/deployment-dispatch";

import { DeploymentHost } from "@/services/cp-api-client";
import {
  dispatches,
  publication,
  PublicationSelection,
  retryPublication,
} from "@/services/deployment";

const publicationInput = Schema.toStandardSchemaV1(PublicationSelection);
const management = Layer.merge(DeploymentReads.layer, DeploymentHost.layer);
type ManagementError = Effect.Error<
  ReturnType<typeof retryPublication | typeof dispatches>
>;

function runManagement<A>(
  program: Effect.Effect<A, ManagementError, DeploymentReads | DeploymentHost>,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(management),
      Effect.mapError((error) => {
        switch (error._tag) {
          case "VerificationNeeded":
            return verificationRequired();
          case "InspectionNotFound":
            return new TRPCError({
              code: "NOT_FOUND",
              message: `${error.resource} not found`,
            });
          case "ImageUnavailable":
            return new TRPCError({
              code: "PRECONDITION_FAILED",
              message:
                "No started deployment image is available for publication recovery",
            });
          case "HandoffUnavailable":
            return new TRPCError({
              code: "BAD_GATEWAY",
              message:
                "Publication recovery was not acknowledged. Check its status before retrying.",
            });
          case "InspectionUnavailable":
            return new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Deployment details are unavailable.",
            });
        }
      }),
    ),
    { signal },
  );
}

export const deploymentRouter = createTRPCRouter({
  publication: authenticatedProcedure
    .input(publicationInput)
    .query(({ ctx, input, signal }) =>
      runManagement(
        publication(
          input.deploymentId,
          ctx.userInfo.user.id,
          ctx.userInfo.permissions?.includes("admin") ?? false,
        ),
        signal,
      ),
    ),
  retryPublication: authenticatedProcedure
    .input(publicationInput)
    .mutation(({ ctx, input, signal }) => {
      // An administrator can still retry their own deployment as an owner.
      const admin = ctx.userInfo.permissions?.includes("admin");
      const access = !admin
        ? "owner"
        : ctx.verified
          ? "administrator"
          : "verification-needed";
      return runManagement(
        retryPublication(input.deploymentId, ctx.userInfo.user.id, access),
        signal,
      );
    }),
  submission: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({
          submissionId: Schema.String.check(Schema.isUUID()),
        }),
      ),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        ProjectImports.use((store) =>
          store.load(ctx.userInfo.user.id, input.submissionId),
        ).pipe(
          Effect.provide(ProjectImports.layer),
          Effect.mapError(deploymentError),
          Effect.map((accepted) =>
            accepted ? submissionResult(accepted) : null,
          ),
        ),
        { signal },
      ),
    ),
  dispatches: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({ appId: AppSelection.fields.appId }),
      ),
    )
    .query(({ ctx, input, signal }) =>
      runManagement(dispatches(input.appId, ctx.userInfo.user.id), signal),
    ),
  deploy: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(DeploymentRequest, {
        leafHook: () => "Invalid deployment request.",
        checkHook: () => "Invalid deployment request.",
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        deployRepository(ctx.userInfo.user.id, input).pipe(
          Effect.provide(importLayer),
          Effect.mapError(deploymentError),
        ),
        { signal },
      ),
    ),
});
