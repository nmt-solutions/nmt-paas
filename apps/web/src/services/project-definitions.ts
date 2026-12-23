import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import { Projects, ProjectServices, ServiceKind } from "@repo/database/schema";

const name = Schema.Trim.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
);

const Service = Schema.Struct({
  name,
  kind: Schema.Literals(ServiceKind.enumValues),
});

export const NewProject = Schema.Struct({
  name,
  services: Schema.Array(Service),
});

export const ProjectId = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(2_147_483_647),
);

export const AddServices = Schema.Struct({
  projectId: ProjectId,
  services: Schema.Array(Service).check(Schema.isMinLength(1)),
});

export class ProjectUnavailable extends Schema.TaggedError<ProjectUnavailable>()(
  "ProjectUnavailable",
  {},
) {}

export class DefinitionUnavailable extends Schema.TaggedError<DefinitionUnavailable>()(
  "DefinitionUnavailable",
  {},
) {}

export class ServiceConflict extends Schema.TaggedError<ServiceConflict>()(
  "ServiceConflict",
  {},
) {}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export async function lockProject(
  tx: Transaction,
  userId: string,
  projectId: number,
) {
  // Retirement and initialization take the exclusive project lifecycle lock.
  // Do not tie up pool connections waiting for those operations to finish.
  const lock = await tx.execute(
    sql`SELECT pg_try_advisory_xact_lock_shared(2222, ${projectId}) AS locked`,
  );
  if (lock.rows[0]?.locked !== true) {
    throw new ProjectUnavailable();
  }

  const [project] = await tx
    .select({ id: Projects.id })
    .from(Projects)
    .where(
      and(
        eq(Projects.id, projectId),
        eq(Projects.userId, userId),
        eq(Projects.resourceStatus, "active"),
      ),
    )
    .for("update");
  if (!project) {
    throw new ProjectUnavailable();
  }

  return project;
}

async function insertProject(tx: Transaction, userId: string, name: string) {
  const [project] = await tx
    .insert(Projects)
    .values({ name, userId, createdBy: userId })
    .returning({ id: Projects.id });
  if (!project) {
    throw new DefinitionUnavailable();
  }

  return project;
}

export const saveDefinitions = Effect.fn("saveDefinitions")(function* (
  userId: string,
  input: typeof NewProject.Type | typeof AddServices.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project =
          "projectId" in input
            ? await lockProject(tx, userId, input.projectId)
            : await insertProject(tx, userId, input.name);

        if (input.services.length) {
          const saved = await tx
            .insert(ProjectServices)
            .values(
              input.services.map((service) => ({
                ...service,
                projectId: project.id,
                createdBy: userId,
              })),
            )
            .onConflictDoNothing()
            .returning({ id: ProjectServices.id });
          // A conflict must roll back the project and every sibling in this request.
          if (saved.length !== input.services.length) {
            throw new ServiceConflict();
          }
        }

        return project;
      }),
    catch: (cause) =>
      cause instanceof ServiceConflict || cause instanceof ProjectUnavailable
        ? cause
        : new DefinitionUnavailable(),
  });
});
