import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { database } from "..";
import {
  lifecycleQuery,
  withLifecycleSession,
  writeFailure,
} from "./lifecycle";
import { Apps, Projects, ProjectServices, ResourceStarts } from "../schema";
import { retireAppVisibility } from "./retirement-visibility";

const retirementSelection = (userId: string) =>
  ({
    columns: {
      id: true,
      name: true,
      resourceStatus: true,
      productionEnvironmentId: true,
    },
    with: {
      services: {
        columns: { id: true, name: true, kind: true, retirement: true },
        where: { createdBy: userId, kind: "database" },
        orderBy: { createdAt: "asc", id: "asc" },
      },
      apps: {
        columns: {
          id: true,
          appName: true,
          createdBy: true,
          resourceStatus: true,
          retirement: true,
        },
        orderBy: { id: "asc" as const },
      },
    },
  }) as const;

export const getOwnedProjectRetirement = (projectId: number, userId: string) =>
  database.query.Projects.findFirst({
    where: { id: projectId, userId, createdBy: userId },
    ...retirementSelection(userId),
  });

export const getOwnedRetiredProjects = (userId: string) =>
  database.query.Projects.findMany({
    where: { userId, createdBy: userId, resourceStatus: "inactive" },
    orderBy: { id: "desc" },
    ...retirementSelection(userId),
  });

class ProjectRetirementBlocked extends Data.TaggedError(
  "ProjectRetirementBlocked",
)<{
  message: string;
}> {}

/** Project lock first, then ascending app locks, all on one dedicated session.
 * App execution/retirement never takes a project lock. No pool slot is held by
 * a waiter and no transaction is open while waiting for in-flight execution. */
export function deactivateProject(projectId: number, userId: string) {
  return withLifecycleSession((connection, lock) =>
    Effect.gen(function* () {
      yield* lock("project", projectId);
      const { rows: lockedApps } = yield* lifecycleQuery(() =>
        connection.query<{ id: number }>(
          `SELECT a.id FROM "Apps" a JOIN "Projects" p ON p.id = a."projectId"
       WHERE p.id = $1 AND p."userId" = $2 AND p."createdBy" = $2
         AND a."createdBy" = $2 ORDER BY a.id`,
          [projectId, userId],
        ),
      );
      for (const app of lockedApps) {
        yield* lock("app", app.id);
      }

      return yield* Effect.tryPromise({
        try: () =>
          database.transaction(async (tx) => {
            const [project] = await tx
              .select()
              .from(Projects)
              .where(
                and(
                  eq(Projects.id, projectId),
                  eq(Projects.userId, userId),
                  eq(Projects.createdBy, userId),
                ),
              )
              .for("update");
            if (!project) return undefined;
            // Keep the active owner's inspect/stop path reachable until the node
            // confirms cleanup. The exclusive lifecycle lock excludes new claims.
            const [issued] = await tx
              .select({ id: ResourceStarts.requestId })
              .from(ResourceStarts)
              .where(
                and(
                  eq(ResourceStarts.projectId, project.id),
                  eq(ResourceStarts.state, "recovery"),
                  isNotNull(ResourceStarts.execution),
                ),
              )
              .limit(1);
            if (issued)
              throw new ProjectRetirementBlocked({
                message: "Execution cleanup pending",
              });
            const [deleting] = await tx
              .select({ id: ResourceStarts.requestId })
              .from(ResourceStarts)
              .where(
                and(
                  eq(ResourceStarts.projectId, project.id),
                  sql`${ResourceStarts.execution}->'postgresDeletion'->>'state' in ('pending','retry')`,
                ),
              )
              .limit(1);
            if (deleting)
              throw new ProjectRetirementBlocked({
                message: "Database deletion pending",
              });
            // Preserve the owner's retry path if only credential cleanup remains.
            const [pending] = await tx
              .select({ id: ProjectServices.id })
              .from(ProjectServices)
              .where(
                and(
                  eq(ProjectServices.projectId, project.id),
                  eq(ProjectServices.createdBy, userId),
                  sql`jsonb_array_length(${ProjectServices.retirement}->'pending') > 0`,
                ),
              )
              .limit(1);
            if (pending)
              throw new ProjectRetirementBlocked({
                message: "Service cleanup pending",
              });
            // These holds have never issued execution authority. Keep uncertain
            // reservations and retained volumes, even after project retirement.
            await tx
              .update(ResourceStarts)
              .set({ state: "released", reason: null })
              .where(
                and(
                  eq(ResourceStarts.ownerId, userId),
                  eq(ResourceStarts.projectId, project.id),
                  eq(
                    ResourceStarts.environmentId,
                    project.productionEnvironmentId,
                  ),
                  inArray(
                    ResourceStarts.serviceId,
                    tx
                      .select({ id: ProjectServices.id })
                      .from(ProjectServices)
                      .where(
                        and(
                          eq(ProjectServices.projectId, project.id),
                          eq(ProjectServices.createdBy, userId),
                        ),
                      ),
                  ),
                  inArray(ResourceStarts.state, [
                    "queued",
                    "waiting",
                    "reserved",
                  ]),
                ),
              );
            const apps = await tx
              .select()
              .from(Apps)
              .where(
                and(eq(Apps.projectId, projectId), eq(Apps.createdBy, userId)),
              )
              .orderBy(Apps.id)
              .for("update");
            // No current workflow adds apps to an existing project. If that changes,
            // refuse an unlocked child rather than racing its execution.
            if (
              apps.length !== lockedApps.length ||
              apps.some((app, index) => app.id !== lockedApps[index]?.id)
            )
              throw new Error("Project membership changed; retry retirement");
            if (project.resourceStatus === "active")
              await tx
                .update(Projects)
                .set({ resourceStatus: "inactive", modifiedBy: userId })
                .where(
                  and(eq(Projects.id, projectId), eq(Projects.userId, userId)),
                );
            for (const app of apps) {
              await retireAppVisibility(tx, app, userId);
            }
            return apps.map((app) => app.id);
          }),
        catch: (cause) =>
          cause instanceof ProjectRetirementBlocked
            ? cause
            : writeFailure(cause),
      }).pipe(Effect.uninterruptible);
    }),
  );
}
