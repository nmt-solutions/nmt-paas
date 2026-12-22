import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  getAppLatestDeployment,
  getUserApp,
} from "@repo/database/access-layer/apps.dal";
import { getEnvVarKeys } from "@repo/database/access-layer/env-vars.dal";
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
export const AppSelection = Schema.Struct({ appId: id });
export const HistorySelection = Schema.Struct({
  appId: id,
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
  app: (appId: number, userId: string) => read(() => getUserApp(appId, userId)),
  keys: (projectId: number) => read(() => getEnvVarKeys(projectId)),
  latest: (appId: number, userId: string) =>
    read(() => getAppLatestDeployment(appId, userId)),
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
  appId: number,
  userId: string,
) {
  const store = yield* DeploymentReads;
  const app = yield* store.app(appId, userId);
  if (!app) {
    return yield* new InspectionNotFound({ resource: "App" });
  }

  const envVars = yield* store.keys(app.projectId);
  return { ...app, envVars };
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
) {
  const store = yield* DeploymentReads;
  return yield* store.latest(appId, userId);
});
