import "server-only";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { getUserProjects } from "@repo/database/access-layer/project.dal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database, type Transaction } from "@repo/database";
import {
  InstallationChanged,
  lockUserInstallation,
} from "@repo/database/access-layer/github.dal";
import { ports } from "@/config/domains.json";
import { and, eq, or, sql } from "@repo/database/drizzle-orm";
import {
  Apps,
  Projects,
  ProjectServices,
  ServiceKind,
} from "@repo/database/schema";
import { lockAccountPlan } from "./account";
import {
  readSources,
  SourceSelection,
  SourceUnavailable,
} from "./source-selection";

const name = Schema.Trim.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
);

const Service = Schema.Struct({
  name,
  kind: Schema.Literals(ServiceKind.enumValues),
  source: Schema.optionalKey(SourceSelection),
}).check(
  Schema.makeFilter(
    (service) => service.kind !== "database" || !service.source,
  ),
);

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

export class CreationLimit extends Schema.TaggedError<CreationLimit>()(
  "CreationLimit",
  { message: Schema.String },
) {}

export async function checkServiceCreations(
  tx: Transaction,
  ownerId: string,
  count: number,
) {
  // Serialize every creation path by owner. Count successful creations in a
  // fresh statement after acquiring the lock, even if later retired.
  const { terms } = await lockAccountPlan(tx, ownerId);
  const recent = await tx.execute(sql`
    SELECT
      (SELECT count(*) FROM ${ProjectServices}
        WHERE ${ProjectServices.createdBy} = ${ownerId}
          AND ${ProjectServices.createdAt} > statement_timestamp() - interval '1 hour')
      +
      (SELECT count(*) FROM ${Apps}
        WHERE ${Apps.createdBy} = ${ownerId}
          AND ${Apps.createdAt} > statement_timestamp() - interval '1 hour')
      AS total
  `);
  const created = Number(recent.rows[0]?.total);
  if (
    !Number.isSafeInteger(created) ||
    created + count > terms.serviceCreationsPerHour
  ) {
    throw new CreationLimit({
      message: `Your account allows ${terms.serviceCreationsPerHour} new services per hour. Try again later.`,
    });
  }
}

export async function lockProject(
  tx: Transaction,
  userId: string,
  projectId: number,
  purpose: "active" | "retirement" = "active",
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
    .select({
      id: Projects.id,
      environmentId: Projects.productionEnvironmentId,
      resourceStatus: Projects.resourceStatus,
    })
    .from(Projects)
    .where(
      and(
        eq(Projects.id, projectId),
        eq(Projects.userId, userId),
        or(
          eq(Projects.resourceStatus, "active"),
          purpose === "retirement"
            ? and(
                eq(Projects.resourceStatus, "inactive"),
                eq(Projects.createdBy, userId),
              )
            : undefined,
        ),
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

const saveDefinitions = Effect.fn("saveDefinitions")(function* (
  userId: string,
  input: typeof NewProject.Type | typeof AddServices.Type,
) {
  const selections = input.services.map(({ kind, source }) => {
    if (!source) return undefined;
    return {
      ...source,
      installCommand: "",
      buildCommand: "",
      startCommand: "",
      ...((kind === "frontend" || kind === "backend") && { port: ports[kind] }),
    };
  });
  const verified = selections.some(Boolean)
    ? yield* readSources(userId, selections)
    : undefined;

  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project =
          "projectId" in input
            ? await lockProject(tx, userId, input.projectId)
            : await insertProject(tx, userId, input.name);

        if (input.services.length) {
          await checkServiceCreations(tx, userId, input.services.length);
          if (verified) {
            await lockUserInstallation(tx, userId, verified.installationId);
          }
          const saved = await tx
            .insert(ProjectServices)
            .values(
              input.services.map(({ kind, name }, index) => ({
                name,
                kind,
                source: verified?.sources[index],
                projectId: project.id,
                createdBy: userId,
                createdAt: sql`statement_timestamp()`,
              })),
            )
            .onConflictDoNothing()
            .returning({ id: ProjectServices.id });
          // A conflict must roll back the project and every sibling in this request.
          if (saved.length !== input.services.length) {
            throw new ServiceConflict();
          }
        }

        return { id: project.id };
      }),
    catch: (cause) =>
      cause instanceof ServiceConflict ||
      cause instanceof ProjectUnavailable ||
      cause instanceof CreationLimit
        ? cause
        : cause instanceof InstallationChanged
          ? new SourceUnavailable()
          : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
});

const definitions = {
  save: saveDefinitions,
  list: (userId: string) =>
    Effect.tryPromise({
      try: () => getUserProjects(userId),
      catch: () => new DefinitionUnavailable(),
    }),
};

export class ProjectDefinitions extends Context.Service<
  ProjectDefinitions,
  typeof definitions
>()("web/services/ProjectDefinitions") {
  static readonly layer = Layer.succeed(ProjectDefinitions, definitions);
}
