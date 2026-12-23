import { getUserProjects } from "@repo/database/access-layer/project.dal";
import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  saveDefinitions,
  AddServices,
  NewProject,
  ProjectUnavailable,
  ServiceConflict,
  DefinitionUnavailable,
} from "@/services/project-definitions";
import {
  retireProject,
  projectRetirementStatus,
  retiredProjects,
} from "../../services/project-retirement";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import z from "zod";

function definitionError(
  error: ProjectUnavailable | ServiceConflict | DefinitionUnavailable,
) {
  if (error._tag === "ProjectUnavailable") {
    return new TRPCError({
      code: "NOT_FOUND",
      message: "This project is unavailable.",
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

const strict = { parseOptions: { onExcessProperty: "error" } } as const;

function save(
  userId: string,
  input: typeof NewProject.Type | typeof AddServices.Type,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    saveDefinitions(userId, input).pipe(Effect.mapError(definitionError)),
    { signal },
  );
}

export const projectRouter = createTRPCRouter({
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

  list: authenticatedProcedure.query(({ ctx }) =>
    getUserProjects(ctx.userInfo.user.id),
  ),

  retired: authenticatedProcedure.query(({ ctx }) =>
    retiredProjects(ctx.userInfo.user.id),
  ),

  retirementStatus: authenticatedProcedure
    .input(z.object({ projectId: z.number().int().positive() }))
    .query(({ ctx, input }) =>
      projectRetirementStatus(input.projectId, ctx.userInfo.user.id),
    ),

  deleteProject: authenticatedProcedure
    .input(z.object({ projectId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      return retireProject(input.projectId, ctx.userInfo.user.id);
    }),
});
