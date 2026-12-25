import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  checkExecution,
  ReleaseControl,
  controlRelease,
  controlService,
  ExecutionRequest,
} from "@/services/bounded-executions";
import activation from "@/config/activation.json";
import {
  postgresDisks,
  DeletePostgresData,
  deletePostgresData,
} from "@/services/postgres-retention";
import {
  retireService,
  ServiceRetirement,
} from "@/services/service-retirement";
import {
  ResizeUnavailable,
  ServiceCommand,
} from "@/services/service-lifecycle";
import {
  ApiDependencyChange,
  appStatuses,
  changeApiDependency,
  changeJobCompatibility,
  changeTaskSettings,
  JobCompatibilityChange,
  jobHistory,
  JobHistoryTarget,
  ReleaseTarget,
  releasesEnabled,
  ReleaseRequest,
  ReviewChanged,
  requestRelease,
  releaseStatus,
} from "@/services/source-releases";
import { TaskSettingsChange } from "@/services/job-settings";
import {
  earlierTaskAttempts,
  olderTaskRuns,
  readTaskResult,
} from "@/services/task-result";
import {
  DomainChange,
  DomainService,
  DomainUnavailable,
  changeDomain,
  serviceDomains,
  DomainProbe,
  checkDomainHTTPS,
} from "@/services/service-domains";
import {
  BindingSource,
  BindingChange,
  BindingConflict,
  privateBindings,
  changeBinding,
} from "@/services/private-bindings";
import {
  CancelRequest,
  cancelStart,
  StartRequest,
  requestStart,
  startStatus,
} from "@/services/resource-starts";
import {
  HardwareSelection,
  HardwareTarget,
  saveHardware,
  serviceHardware,
  SizeUnavailable,
  StartInProgress,
  StorageLimit,
} from "@/services/service-hardware";
import {
  ProjectDefinitions,
  ProjectId,
  CreationLimit,
  AddServices,
  NewProject,
  ProjectUnavailable,
  ServiceConflict,
  DefinitionUnavailable,
} from "@/services/project-definitions";
import {
  ProductionSource,
  saveProductionSource,
  SourceChanged,
  SourceUnavailable,
} from "@/services/production-source";
import {
  retireProjectEffect,
  projectRetirementStatus,
  listRetiredProjects,
} from "../../services/project-retirement";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import { releaseErrors } from "../release-errors.mjs";
import { runRetirement } from "@/services/apps";
import type { TransferLimit } from "../../services/public-transfer";

function definitionError(
  error:
    | ProjectUnavailable
    | BindingConflict
    | DomainUnavailable
    | ServiceConflict
    | CreationLimit
    | DefinitionUnavailable
    | SizeUnavailable
    | ResizeUnavailable
    | StartInProgress
    | StorageLimit
    | TransferLimit
    | ReviewChanged
    | SourceChanged
    | SourceUnavailable,
) {
  if (error._tag === "TransferLimit") {
    return new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message:
        "Monthly transfer limit reached. Upgrade or wait for the UTC reset.",
    });
  }
  if (error._tag === "SourceChanged") {
    return new TRPCError({
      code: "CONFLICT",
      message:
        "Source changed while saving. Review the latest commit and try again.",
    });
  }
  if (error._tag === "ReviewChanged") {
    return new TRPCError({
      code: "CONFLICT",
      message: releaseErrors.review,
    });
  }
  if (error._tag === "DomainUnavailable") {
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "Use a domain you control, without a protocol, port or path.",
    });
  }
  if (error._tag === "BindingConflict") {
    return new TRPCError({
      code: "CONFLICT",
      message:
        "This connection has changed. Check its current status and try again.",
    });
  }
  if (error._tag === "StartInProgress") {
    return new TRPCError({
      code: "CONFLICT",
      message: releaseErrors.busy,
    });
  }
  if (error._tag === "CreationLimit") {
    return new TRPCError({ code: "TOO_MANY_REQUESTS", message: error.message });
  }
  if (error._tag === "StorageLimit") {
    return new TRPCError({
      code: "CONFLICT",
      message: `This would exceed your account’s ${error.limitBytes / 1_000_000_000} GB persistent data limit. Your settings are unchanged.`,
    });
  }
  if (error._tag === "ResizeUnavailable") {
    const reasons = {
      host: "Not enough host capacity. Try again later.",
      storage:
        "Not enough persistent storage. Release unused capacity or upgrade.",
      account:
        "Not enough account capacity. Stop another service or choose a smaller size.",
      allowance:
        "Not enough compute allowance. Check your account or wait for the next reset.",
    };
    return new TRPCError({ code: "CONFLICT", message: reasons[error.reason] });
  }
  if (error._tag === "SizeUnavailable") {
    return new TRPCError({
      code: "BAD_REQUEST",
      message: releaseErrors.size,
    });
  }
  if (error._tag === "SourceUnavailable") {
    return new TRPCError({
      code: "FORBIDDEN",
      message: releaseErrors.source,
    });
  }
  if (error._tag === "ProjectUnavailable") {
    return new TRPCError({
      code: "NOT_FOUND",
      message: releaseErrors.project,
    });
  }
  if (error._tag === "ServiceConflict") {
    return new TRPCError({
      code: "CONFLICT",
      message: "A project can have only one frontend, backend and database.",
    });
  }

  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Could not save your changes.",
  });
}

const projectSelection = Schema.toStandardSchemaV1(
  Schema.Struct({ projectId: ProjectId }),
);
const strict = { parseOptions: { onExcessProperty: "error" } } as const;

function save(
  userId: string,
  input: typeof NewProject.Type | typeof AddServices.Type,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    Effect.flatMap(ProjectDefinitions, (store) =>
      store.save(userId, input),
    ).pipe(
      Effect.provide(ProjectDefinitions.layer),
      Effect.mapError(definitionError),
    ),
    { signal },
  );
}

export const projectRouter = createTRPCRouter({
  deletePostgresData: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(DeletePostgresData, strict))
    .mutation(({ ctx, input }) =>
      Effect.runPromise(
        deletePostgresData(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
      ),
    ),

  postgresDisks: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ServiceRetirement, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        postgresDisks(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  retireService: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ServiceRetirement, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        retireService(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  create: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(NewProject, strict))
    .mutation(({ ctx, input, signal }) =>
      save(ctx.userInfo.user.id, input, signal),
    ),

  addServices: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(AddServices, strict))
    .mutation(({ ctx, input, signal }) =>
      save(ctx.userInfo.user.id, input, signal),
    ),

  domains: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(DomainService, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        serviceDomains(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  checkDomainHTTPS: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(DomainProbe, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        checkDomainHTTPS(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  changeDomain: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(DomainChange, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        changeDomain(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  privateBindings: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(BindingSource, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        privateBindings(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  changeBinding: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(BindingChange, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        changeBinding(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  hardware: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(HardwareTarget, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        serviceHardware(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  startStatus: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(HardwareTarget, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        startStatus(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  appStatuses: authenticatedProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(
      appStatuses(ctx.userInfo.user.id).pipe(Effect.mapError(definitionError)),
      { signal },
    ),
  ),

  jobHistory: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(JobHistoryTarget, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        jobHistory(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  changeJobCompatibility: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(JobCompatibilityChange, strict))
    .mutation(({ ctx, input }) =>
      Effect.runPromise(
        changeJobCompatibility(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
      ),
    ),

  changeApiDependency: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ApiDependencyChange, strict))
    .mutation(({ ctx, input }) =>
      Effect.runPromise(
        changeApiDependency(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
      ),
    ),

  changeTaskSettings: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(TaskSettingsChange, strict))
    .mutation(({ ctx, input }) =>
      Effect.runPromise(
        changeTaskSettings(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
      ),
    ),

  taskCheckpoint: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({
          runId: Schema.String.check(Schema.isUUID()),
          number: Schema.Int.check(Schema.isGreaterThan(0)),
        }),
        strict,
      ),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        readTaskResult(ctx.userInfo.user.id, input.runId, input.number).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  earlierTaskAttempts: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(
        Schema.Struct({
          runId: Schema.String.check(Schema.isUUID()),
          before: Schema.Int.check(
            Schema.isBetween({ minimum: 2, maximum: 10011 }),
          ),
        }),
        strict,
      ),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        earlierTaskAttempts(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  olderTaskRuns: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(Schema.String.check(Schema.isUUID()), strict),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        olderTaskRuns(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  taskResult: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(Schema.String.check(Schema.isUUID()), strict),
    )
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        readTaskResult(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  releaseStatus: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ReleaseTarget, strict))
    .query(({ ctx, input, signal }) =>
      Effect.runPromise(
        releaseStatus(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  controlService: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ServiceCommand, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        controlService(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  controlRelease: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ReleaseControl, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        controlRelease(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  requestRelease: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ReleaseRequest, strict))
    .mutation(({ ctx, input, signal }) => {
      if (!releasesEnabled) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: releaseErrors.checks,
        });
      }
      return Effect.runPromise(
        requestRelease(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      );
    }),

  requestStart: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(StartRequest, strict))
    .mutation(({ ctx, input, signal }) => {
      if (!activation.publicWorkloads) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Public workload admission is closed.",
        });
      }
      return Effect.runPromise(
        requestStart(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      );
    }),

  checkExecution: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ExecutionRequest, strict))
    .mutation(({ ctx, input, signal }) => {
      if (input.action === "start" && !activation.publicWorkloads) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Public workload admission is closed.",
        });
      }
      return Effect.runPromise(
        checkExecution(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      );
    }),

  cancelStart: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(CancelRequest, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        cancelStart(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  saveHardware: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(HardwareSelection, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        saveHardware(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  saveSource: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(ProductionSource, strict))
    .mutation(({ ctx, input, signal }) =>
      Effect.runPromise(
        saveProductionSource(ctx.userInfo.user.id, input).pipe(
          Effect.mapError(definitionError),
        ),
        { signal },
      ),
    ),

  list: authenticatedProcedure.query(({ ctx, signal }) =>
    Effect.runPromise(
      ProjectDefinitions.use((store) => store.list(ctx.userInfo.user.id)).pipe(
        Effect.provide(ProjectDefinitions.layer),
        Effect.mapError(
          () =>
            new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: "Unable to load projects.",
            }),
        ),
      ),
      { signal },
    ),
  ),

  retired: authenticatedProcedure.query(({ ctx, signal }) =>
    runRetirement(listRetiredProjects(ctx.userInfo.user.id), "project", signal),
  ),

  retirementStatus: authenticatedProcedure
    .input(projectSelection)
    .query(({ ctx, input, signal }) =>
      runRetirement(
        projectRetirementStatus(input.projectId, ctx.userInfo.user.id),
        "project",
        signal,
      ),
    ),

  deleteProject: authenticatedProcedure
    .input(projectSelection)
    .mutation(({ ctx, input, signal }) =>
      runRetirement(
        retireProjectEffect(input.projectId, ctx.userInfo.user.id),
        "project",
        signal,
      ),
    ),
});
