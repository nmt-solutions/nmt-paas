import z from "zod";
import {
  authenticatedProcedure,
  createTRPCRouter,
  verificationRequired,
} from "../init";
import { getUserApp } from "@repo/database/access-layer/apps.dal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { getAppDispatches } from "@repo/database/access-layer/deployment-dispatch.dal";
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

import { getPublicationDeployment } from "@repo/database/access-layer/deployment-publication.dal";
import cpApiClient from "@/services/cp-api-client";

const publicationInput = z.object({
  deploymentId: z.number().int().positive(),
});

const requirePublication = async (
  deploymentId: number,
  userId: string,
  access: "owner" | "administrator" | "verification-needed",
) => {
  const record = await getPublicationDeployment(
    deploymentId,
    userId,
    access === "administrator",
  );
  if (!record && access === "verification-needed") {
    throw verificationRequired();
  }
  if (!record)
    throw new TRPCError({ code: "NOT_FOUND", message: "Deployment not found" });
  return record;
};

export const deploymentRouter = createTRPCRouter({
  publication: authenticatedProcedure
    .input(publicationInput)
    .query(async ({ ctx, input }) => {
      const record = await requirePublication(
        input.deploymentId,
        ctx.userInfo.user.id,
        ctx.userInfo.permissions?.includes("admin") ? "administrator" : "owner",
      );
      return {
        deploymentId: record.deploymentId,
        status: record.status,
        publication: record.publication,
      };
    }),
  retryPublication: authenticatedProcedure
    .input(publicationInput)
    .mutation(async ({ ctx, input }) => {
      // An administrator can still retry their own deployment as an owner.
      const isAdmin = ctx.userInfo.permissions?.includes("admin");
      const record = await requirePublication(
        input.deploymentId,
        ctx.userInfo.user.id,
        !isAdmin
          ? "owner"
          : ctx.verified
            ? "administrator"
            : "verification-needed",
      );
      if (!record.publication || record.status !== "success")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No started deployment image is available for publication recovery",
        });
      if (record.publication.status === "published")
        return { deploymentId: input.deploymentId, queued: false };
      try {
        // The worker receives the deployment owner even when an administrator
        // requests recovery. Host credentials and image selection stay server-side.
        await cpApiClient.queuePublication(input.deploymentId, record.userId);
      } catch {
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message:
            "Publication recovery was not acknowledged. Check its status before retrying.",
        });
      }
      return { deploymentId: input.deploymentId, queued: true };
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
    .input(z.object({ appId: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      if (!(await getUserApp(input.appId, ctx.userInfo.user.id)))
        throw new TRPCError({ code: "NOT_FOUND", message: "App not found" });
      return getAppDispatches(input.appId, ctx.userInfo.user.id);
    }),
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
