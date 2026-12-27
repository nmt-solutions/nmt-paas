import "server-only";
import * as Effect from "effect/Effect";
import { serviceLists } from "@repo/database/access-layer/project.dal";
import type { getOwnedProjectRetirement } from "@repo/database/access-layer/project-retirement.dal";
import { retireApp, RetirementMissing, RetirementStore } from "./apps";

function outcome(
  project: NonNullable<Awaited<ReturnType<typeof getOwnedProjectRetirement>>>,
  userId: string,
) {
  const complete = project.apps.every(
    (app) =>
      app.resourceStatus === "inactive" &&
      app.retirement?.status === "complete",
  );
  return {
    ...project,
    ...serviceLists(project.services, project.productionEnvironmentId),
    // A manually linked foreign child cannot grant access through its parent.
    // Keep it in the completion check, but never expose its identity/outcome.
    apps: project.apps
      .filter((app) => app.createdBy === userId)
      .map((app) => ({
        id: app.id,
        appName: app.appName,
        resourceStatus: app.resourceStatus,
        retirement: app.retirement,
      })),
    retirement:
      project.resourceStatus === "active"
        ? null
        : {
            status: complete ? ("complete" as const) : ("pending" as const),
            message: complete
              ? "Owned runtime cleanup complete for every app."
              : "Runtime cleanup incomplete. Retry cleanup to recover unfinished apps.",
          },
  };
}

export const listRetiredProjects = Effect.fn("listRetiredProjects")(function* (
  userId: string,
) {
  const store = yield* RetirementStore;
  const projects = yield* store.list(userId);
  return projects.map((project) => outcome(project, userId));
});

export const projectRetirementStatus = Effect.fn("projectRetirementStatus")(
  function* (projectId: number, userId: string) {
    const store = yield* RetirementStore;
    const project = yield* store.project(projectId, userId);
    if (!project) return yield* new RetirementMissing({ resource: "Project" });
    return outcome(project, userId);
  },
);

export const retireProjectEffect = Effect.fn("retireProject")(function* (
  projectId: number,
  userId: string,
) {
  yield* projectRetirementStatus(projectId, userId);
  const store = yield* RetirementStore;
  const appIds = yield* store.hideProject(projectId, userId);
  if (!appIds) return yield* new RetirementMissing({ resource: "Project" });

  // The visibility scope has released every lock. Each app now has its own
  // scope. Failed writes leave it pending without preventing sibling cleanup.
  for (const appId of appIds) {
    yield* retireApp(appId, userId).pipe(Effect.ignore);
  }
  return yield* projectRetirementStatus(projectId, userId);
});
