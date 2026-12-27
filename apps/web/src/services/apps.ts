import "server-only";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { TRPCError } from "@trpc/server";
import {
  deactivateOwnedApp,
  getOwnedAppRetirement,
  saveAppRetirementCleanup,
} from "@repo/database/access-layer/app-retirement.dal";
import {
  deactivateProject,
  getOwnedProjectRetirement,
  getOwnedRetiredProjects,
} from "@repo/database/access-layer/project-retirement.dal";
import { withAppLifecycle } from "@repo/database/access-layer/lifecycle";
import { DeploymentHost } from "./cp-api-client";

export class RetirementMissing extends Data.TaggedError("RetirementMissing")<{
  resource: "App" | "Project";
}> {}
export class RetirementUnavailable extends Data.TaggedError(
  "RetirementUnavailable",
) {}

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new RetirementUnavailable(),
  }).pipe(Effect.uninterruptible);
}

const records = {
  app: (appId: number, owner: string, projectId?: number) =>
    persist(() => getOwnedAppRetirement(appId, owner, projectId)),
  hideApp: (appId: number, owner: string) =>
    persist(() => deactivateOwnedApp(appId, owner)),
  save: (appId: number, owner: string, complete: boolean) =>
    persist(() => saveAppRetirementCleanup(appId, owner, complete)),
  project: (projectId: number, owner: string) =>
    persist(() => getOwnedProjectRetirement(projectId, owner)),
  list: (owner: string) => persist(() => getOwnedRetiredProjects(owner)),
  hideProject: (projectId: number, owner: string) =>
    deactivateProject(projectId, owner).pipe(
      Effect.mapError(() => new RetirementUnavailable()),
    ),
};

export class RetirementStore extends Context.Service<
  RetirementStore,
  typeof records
>()("web/services/RetirementStore") {
  static readonly layer = Layer.succeed(RetirementStore, records);
}

const retirementLayer = Layer.merge(
  RetirementStore.layer,
  DeploymentHost.layer,
);

export function runRetirement<A>(
  program: Effect.Effect<
    A,
    RetirementMissing | RetirementUnavailable,
    RetirementStore | DeploymentHost
  >,
  resource: "app" | "project",
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(retirementLayer),
      Effect.mapError((error) =>
        error._tag === "RetirementMissing"
          ? new TRPCError({
              code: "NOT_FOUND",
              message: `${error.resource} not found`,
            })
          : new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: `Unable to retire ${resource}. Check its status before retrying.`,
            }),
      ),
    ),
    { signal },
  );
}

export const retirementStatus = Effect.fn("retirementStatus")(function* (
  appId: number,
  userId: string,
  projectId?: number,
) {
  const store = yield* RetirementStore;
  const app = yield* store.app(appId, userId, projectId);
  if (!app) return yield* new RetirementMissing({ resource: "App" });
  return app;
});

export const retireApp = Effect.fn("retireApp")(function* (
  appId: number,
  userId: string,
) {
  yield* retirementStatus(appId, userId);
  const store = yield* RetirementStore;
  const host = yield* DeploymentHost;

  // Recheck after the wait. Visibility and pending cleanup commit before
  // host I/O, so interruption never implies that removal was confirmed.
  const cleanup = Effect.gen(function* () {
    const app = yield* retirementStatus(appId, userId);
    if (app.retirement?.status === "complete") return app;
    const deployments = yield* store.hideApp(appId, userId);
    if (!deployments) return yield* new RetirementMissing({ resource: "App" });

    const ids = deployments.map((deployment) => deployment.id);
    const complete = yield* host
      .retire(appId, ids)
      .pipe(Effect.catchTag("HandoffUnavailable", () => Effect.succeed(false)));
    yield* store.save(appId, userId, complete);
    return yield* retirementStatus(appId, userId);
  });
  return yield* withAppLifecycle(appId, cleanup).pipe(
    Effect.catchTag("LifecycleUnavailable", () =>
      Effect.fail(new RetirementUnavailable()),
    ),
  );
});
