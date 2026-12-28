import { RuntimeSelection } from "@repo/api-sdk/models/node-operation";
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
import { listRuntimes, controlRuntime } from "@/services/node-operations";
import { adminProcedure, createTRPCRouter, nodeAdminProcedure } from "../init";
import { AuditSearch, auditHistory } from "@/services/security-audit";
import { operationalHealth } from "@/services/operational-health";
import { hasVerification } from "@/services/admin-verification";
import { RegistryCleaner } from "@/services/registry-cleaner";
import { listPools, savePool, PoolEdit } from "@/services/provisioning";
import { HostSelection, manageExistingHost } from "@/services/existing-host";
import {
  retireWorker,
  RetirementSelection,
} from "@/services/worker-retirement";
import {
  imageCleanup,
  removeImage,
  CleanupSelection,
} from "@/services/image-cleanup";
import {
  executionIncidents,
  RecoverySelection,
  recoverExecution,
} from "@/services/bounded-executions";
import {
  listNodes,
  manageNode,
  NodeSelection,
} from "@/services/node-enrollment";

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
  health: adminProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(operationalHealth(ctx.userInfo.user.id), { signal }),
  ),
  audit: adminProcedure
    .input(
      Schema.toStandardSchemaV1(AuditSearch, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(auditHistory(ctx.userInfo.user.id, input), { signal }),
    ),
  retireWorker: adminProcedure
    .input(
      Schema.toStandardSchemaV1(RetirementSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        retireWorker(
          ctx.userInfo.user.id,
          input,
          hasVerification(ctx.userInfo),
        ).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Reload and check retirement approval.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  manageExistingHost: adminProcedure
    .input(
      Schema.toStandardSchemaV1(HostSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        manageExistingHost(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Reload and check host approval.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  savePool: adminProcedure
    .input(
      Schema.toStandardSchemaV1(PoolEdit, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        savePool(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Reload and check the pool limits.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  provisioningPools: adminProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(listPools(ctx.userInfo.user.id), { signal }),
  ),
  removeImage: adminProcedure
    .input(
      Schema.toStandardSchemaV1(CleanupSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        removeImage(ctx.userInfo.user.id, input).pipe(
          Effect.provide(RegistryCleaner.layer),
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Refresh and check the current image.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  imageCleanup: adminProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(imageCleanup(ctx.userInfo.user.id), { signal }),
  ),
  executionIncidents: adminProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(executionIncidents(ctx.userInfo.user.id), { signal }),
  ),
  recoverExecution: adminProcedure
    .input(
      Schema.toStandardSchemaV1(RecoverySelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        recoverExecution(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Reload and check the current execution.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  manageNode: nodeAdminProcedure
    .input(
      Schema.toStandardSchemaV1(NodeSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        manageNode(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(
            () =>
              new TRPCError({
                code: "PRECONDITION_FAILED",
                message: "Reload and check node status.",
              }),
          ),
        ),
        { signal },
      ),
    ),
  nodes: nodeAdminProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(listNodes(ctx.userInfo.user.id), { signal }),
  ),
  targets: adminProcedure.query(({ signal }) => run(listTargets(), signal)),
  initialize: adminProcedure
    .input(
      Schema.toStandardSchemaV1(TargetSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ input, ctx, signal }) =>
      run(initialize(input.targetId, ctx.userInfo.user.id), signal),
    ),
  runtimes: adminProcedure.query(({ ctx, signal }) =>
    run(listRuntimes(ctx.userInfo.user.id), signal),
  ),
  operate: adminProcedure
    .input(
      Schema.toStandardSchemaV1(RuntimeSelection, {
        parseOptions: { onExcessProperty: "error" },
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      run(controlRuntime(input, ctx.userInfo.user.id), signal),
    ),
});
