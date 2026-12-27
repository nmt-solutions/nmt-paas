import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { getAppDispatches } from "@repo/database/access-layer/deployment-dispatch.dal";
import { getPublicationDeployment } from "@repo/database/access-layer/deployment-publication.dal";
import {
  getAppLatestDeployment,
  getUserApp,
} from "@repo/database/access-layer/apps.dal";
import {
  getLogDeployment,
  readDeploymentLogs,
  type LogSelection,
} from "@repo/database/access-layer/deployment-logs.dal";
import {
  DEPLOYMENT_LOG_MAX_PAGE_SIZE,
  DEPLOYMENT_LOG_PAGE_SIZE,
} from "@repo/database/access-layer/deployment-log-limits";

const id = Schema.Int.check(Schema.isGreaterThan(0));
export const AppSelection = Schema.Struct({
  appId: id,
  projectId: Schema.optional(id),
});
export const HistorySelection = Schema.Struct({
  ...AppSelection.fields,
  deploymentId: id,
  limit: Schema.optional(
    id.check(Schema.isLessThanOrEqualTo(DEPLOYMENT_LOG_MAX_PAGE_SIZE)),
  ),
  before: Schema.optional(id),
  after: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
}).check(
  Schema.makeFilter(
    ({ before, after }) =>
      before === undefined ||
      after === undefined ||
      "Choose either before or after",
  ),
);

export class InspectionUnavailable extends Schema.TaggedError<InspectionUnavailable>()(
  "InspectionUnavailable",
  {},
) {}
export class InspectionNotFound extends Schema.TaggedError<InspectionNotFound>()(
  "InspectionNotFound",
  {
    resource: Schema.Literals(["App", "Deployment"]),
  },
) {}

function read<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new InspectionUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new InspectionUnavailable()),
    }),
  );
}

const databaseReads = {
  publication: (deploymentId: number, owner: string, administrator: boolean) =>
    read(() => getPublicationDeployment(deploymentId, owner, administrator)),
  dispatches: (appId: number, owner: string) =>
    read(() => getAppDispatches(appId, owner)),
  app: (appId: number, userId: string, projectId?: number) =>
    read(() => getUserApp(appId, userId, projectId)),
  latest: (appId: number, userId: string, projectId?: number) =>
    read(() => getAppLatestDeployment(appId, userId, projectId)),
  selected: (selection: LogSelection) =>
    read(() => getLogDeployment(selection)),
  history: (input: typeof HistorySelection.Type, userId: string) =>
    read(() =>
      readDeploymentLogs({
        ...input,
        userId,
        limit: input.limit ?? DEPLOYMENT_LOG_PAGE_SIZE,
      }),
    ),
};

export class DeploymentReads extends Context.Service<
  DeploymentReads,
  typeof databaseReads
>()("web/services/DeploymentReads") {
  static readonly layer = Layer.succeed(DeploymentReads, databaseReads);
}

export const inspectApp = Effect.fn("inspectApp")(function* (
  { appId, projectId }: typeof AppSelection.Type,
  userId: string,
) {
  const store = yield* DeploymentReads;
  const app = yield* store.app(appId, userId, projectId);
  if (!app?.project) {
    return yield* new InspectionNotFound({ resource: "App" });
  }

  const { envVars, ...project } = app.project;
  return { ...app, project, envVars };
});

export const inspectHistory = Effect.fn("inspectHistory")(function* (
  input: typeof HistorySelection.Type,
  userId: string,
) {
  const store = yield* DeploymentReads;
  const page = yield* store.history(input, userId);
  if (!page) {
    return yield* new InspectionNotFound({ resource: "Deployment" });
  }
  return page;
});

export const latestRuntime = Effect.fn("latestRuntime")(function* (
  appId: number,
  userId: string,
  projectId?: number,
) {
  const store = yield* DeploymentReads;
  return yield* store.latest(appId, userId, projectId);
});
