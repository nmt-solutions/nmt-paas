import {
  AppChanges,
  AppConfig,
  AppVariable,
  RemoveVariable,
} from "@/services/app-changes";
import { TRPCError } from "@trpc/server";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import { retireApp, retirementStatus, runRetirement } from "@/services/apps";
import { importLayer, redeploy } from "@/services/projects";
import { deploymentError } from "@/services/deployment-dispatch";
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

const appIdInput = Schema.toStandardSchemaV1(
  Schema.Struct({ appId: AppSelection.fields.appId }),
);

function changeApp(
  operation: (
    changes: AppChanges["Service"],
  ) => ReturnType<AppChanges["Service"]["configure"]>,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    Effect.flatMap(AppChanges, operation).pipe(
      Effect.provide(AppChanges.layer),
      Effect.mapError((error) =>
        error._tag === "SettingMissing"
          ? new TRPCError({ code: "NOT_FOUND", message: error.message })
          : new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Unable to save changes. Reload and try again.",
            }),
      ),
    ),
    { signal },
  );
}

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
    .input(Schema.toStandardSchemaV1(AppConfig))
    .mutation(({ ctx, input, signal }) =>
      changeApp(
        (changes) => changes.configure(ctx.userInfo.user.id, input),
        signal,
      ),
    ),
  addEnvVar: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(AppVariable, {
        leafHook: () => "Invalid environment variable.",
        checkHook: () => "Invalid environment variable.",
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      changeApp((changes) => changes.add(ctx.userInfo.user.id, input), signal),
    ),
  deleteEnvVar: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(RemoveVariable))
    .mutation(({ ctx, input, signal }) =>
      changeApp(
        (changes) => changes.remove(ctx.userInfo.user.id, input),
        signal,
      ),
    ),
  delete: authenticatedProcedure
    .input(appIdInput)
    .mutation(({ ctx, input, signal }) =>
      runRetirement(
        retireApp(input.appId, ctx.userInfo.user.id),
        "app",
        signal,
      ),
    ),
  retirementStatus: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AppSelection))
    .query(({ ctx, input, signal }) =>
      runRetirement(
        retirementStatus(input.appId, ctx.userInfo.user.id, input.projectId),
        "app",
        signal,
      ),
    ),
  redeploy: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({
          appId: AppSelection.fields.appId,
          submissionId: Schema.optional(Schema.String.check(Schema.isUUID())),
        }),
      ),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        redeploy(ctx.userInfo.user.id, input.appId, input.submissionId).pipe(
          Effect.provide(importLayer),
          Effect.mapError(deploymentError),
        ),
        { signal },
      ),
    ),
  getLatestSuccessDeployment: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AppSelection))
    .query(({ ctx, input, signal }) =>
      runInspection(
        latestRuntime(input.appId, ctx.userInfo.user.id, input.projectId),
        signal,
      ),
    ),
});
