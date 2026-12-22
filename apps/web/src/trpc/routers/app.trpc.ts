import { saveEnvVars } from "@/services/env-vars";
import { getUserApp, updateApp } from "@repo/database/access-layer/apps.dal";
import {
  deactivateEnvVar,
  getEnvVarKeys,
} from "@repo/database/access-layer/env-vars.dal";
import { updateFrameworkConfig } from "@repo/database/access-layer/framework-config.dal";
import { TRPCError } from "@trpc/server";
import z from "zod";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import { retireApp, retirementStatus } from "@/services/apps";
import { redeployApp } from "@/services/projects";
import {
  deploymentSubmission,
  dispatchSubmission,
  existingSubmission,
} from "@/services/deployment-dispatch";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  AppSelection,
  DeploymentReads,
  HistorySelection,
  inspectApp,
  inspectHistory,
  latestRuntime,
  type InspectionNotFound,
  type InspectionUnavailable,
} from "@/services/deployment-inspection";

function runInspection<A>(
  program: Effect.Effect<
    A,
    InspectionNotFound | InspectionUnavailable,
    DeploymentReads
  >,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(DeploymentReads.layer),
      Effect.mapError((error) =>
        error._tag === "InspectionNotFound"
          ? new TRPCError({
              code: "NOT_FOUND",
              message: `${error.resource} not found`,
            })
          : new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Deployment details are unavailable.",
            }),
      ),
    ),
    { signal },
  );
}

const appIdInput = z.object({ appId: z.number().int().positive() });

const requireApp = async (appId: number, userId: string) => {
  const app = await getUserApp(appId, userId);
  if (!app)
    throw new TRPCError({ code: "NOT_FOUND", message: "App not found" });
  return app;
};

export const appRouter = createTRPCRouter({
  deploymentLogs: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(HistorySelection))
    .query(({ ctx, input, signal }) =>
      runInspection(inspectHistory(input, ctx.userInfo.user.id), signal),
    ),
  get: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AppSelection))
    .query(({ ctx, input, signal }) =>
      runInspection(inspectApp(input.appId, ctx.userInfo.user.id), signal),
    ),
  updateConfig: authenticatedProcedure
    .input(
      appIdInput.extend({
        appName: z.string().min(1).max(80),
        rootDirectory: z.string().min(1),
        installCommand: z.string().min(1),
        buildCommand: z.string().min(1),
        startCommand: z.string().min(1),
        outputDirectory: z.string().min(1),
        port: z.number().int().min(1).max(65535),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireApp(input.appId, ctx.userInfo.user.id);
      await updateApp(input.appId, ctx.userInfo.user.id, {
        appName: input.appName,
      });
      await updateFrameworkConfig(input.appId, ctx.userInfo.user.id, input);
      return { success: true };
    }),
  addEnvVar: authenticatedProcedure
    .input(
      appIdInput.extend({
        key: z.string().min(1),
        value: z.string(),
        env: z.enum(["production", "preview"]).default("production"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const app = await requireApp(input.appId, ctx.userInfo.user.id);
      await saveEnvVars(
        [{ key: input.key, value: input.value }],
        app.projectId,
        input.env,
        ctx.userInfo.user.id,
      );
      return { success: true };
    }),
  deleteEnvVar: authenticatedProcedure
    .input(
      z.object({
        appId: z.number().int().positive(),
        envVarId: z.number().int().positive(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const app = await requireApp(input.appId, ctx.userInfo.user.id);
      const keys = await getEnvVarKeys(app.projectId);
      if (!keys.some((item) => item.id === input.envVarId))
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Environment variable not found",
        });
      await deactivateEnvVar(input.envVarId, ctx.userInfo.user.id);
      return { success: true };
    }),
  delete: authenticatedProcedure
    .input(appIdInput)
    .mutation(async ({ ctx, input }) => {
      return retireApp(input.appId, ctx.userInfo.user.id);
    }),
  retirementStatus: authenticatedProcedure
    .input(appIdInput)
    .query(({ ctx, input }) =>
      retirementStatus(input.appId, ctx.userInfo.user.id),
    ),
  redeploy: authenticatedProcedure
    .input(appIdInput.extend({ submissionId: z.uuid().optional() }))
    .mutation(async ({ ctx, input }) => {
      const app = await requireApp(input.appId, ctx.userInfo.user.id);
      const submission = deploymentSubmission(
        ctx.userInfo.user.id,
        input.submissionId,
        { operation: "redeploy", appId: input.appId },
      );
      if (await existingSubmission(submission))
        return dispatchSubmission(submission);
      const previousDeployment = [...app.deployments].sort(
        (a, b) => b.id - a.id,
      )[0];
      if (!previousDeployment) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This app has no previous deployment to redeploy.",
        });
      }
      await redeployApp({
        submission,
        userId: ctx.userInfo.user.id,
        appId: app.id,
        repoId: app.repoId,
        branch: previousDeployment.branch,
      });
      return dispatchSubmission(submission);
    }),
  getLatestSuccessDeployment: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AppSelection))
    .query(({ ctx, input, signal }) =>
      runInspection(latestRuntime(input.appId, ctx.userInfo.user.id), signal),
    ),
});
