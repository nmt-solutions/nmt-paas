import { encrypt } from "@/services/env-vars";
import { getUserApp, updateApp } from "@repo/database/access-layer/apps.dal";
import {
  createEnvVar,
  deactivateEnvVar,
} from "@repo/database/access-layer/env-vars.dal";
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

const changeApp = Effect.fn("changeApp")(function* (
  save: () => Promise<boolean>,
  missing = "App not found",
) {
  const changed = yield* Effect.tryPromise({
    try: save,
    catch: () =>
      new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to save changes. Reload and try again.",
      }),
  });
  if (!changed) {
    return yield* Effect.fail(
      new TRPCError({ code: "NOT_FOUND", message: missing }),
    );
  }
  return { success: true };
});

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
      runInspection(inspectApp(input, ctx.userInfo.user.id), signal),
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
      const { appId, appName, ...settings } = input;
      return Effect.runPromise(
        changeApp(() =>
          updateApp(appId, ctx.userInfo.user.id, { appName, settings }),
        ),
      );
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
      const userId = ctx.userInfo.user.id;
      const app = await requireApp(input.appId, userId);
      return Effect.runPromise(
        changeApp(() =>
          createEnvVar(input.appId, userId, {
            key: input.key,
            encryptedValue: encrypt(input.value),
            projectId: app.projectId,
            env: input.env,
          }),
        ),
      );
    }),
  deleteEnvVar: authenticatedProcedure
    .input(
      z.object({
        appId: z.number().int().positive(),
        envVarId: z.number().int().positive(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return Effect.runPromise(
        changeApp(
          () =>
            deactivateEnvVar(input.appId, input.envVarId, ctx.userInfo.user.id),
          "Environment variable not found",
        ),
      );
    }),
  delete: authenticatedProcedure
    .input(appIdInput)
    .mutation(async ({ ctx, input }) => {
      return retireApp(input.appId, ctx.userInfo.user.id);
    }),
  retirementStatus: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AppSelection))
    .query(({ ctx, input }) =>
      retirementStatus(input.appId, ctx.userInfo.user.id, input.projectId),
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
      runInspection(
        latestRuntime(input.appId, ctx.userInfo.user.id, input.projectId),
        signal,
      ),
    ),
});
