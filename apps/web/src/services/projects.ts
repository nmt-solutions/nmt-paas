import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  getActiveApp,
  getUserApp,
  getAppByRepoId,
  hasUserAppForRepo,
} from "@repo/database/access-layer/apps.dal";
import { InstallationChanged } from "@repo/database/access-layer/github.dal";
import {
  admitDeploymentEffect,
  type Submission,
} from "@repo/database/access-layer/deployment-dispatch.dal";
import { createProjectImport } from "@repo/database/access-layer/project-import.dal";
import { DeploymentHost } from "./cp-api-client";
import { encrypt } from "./env-vars";
import { Github, type GithubInstallation } from "./github";
import {
  admissionError,
  deploymentError,
  SubmissionError,
  deploymentSubmission,
  handOffSubmission,
  loadSubmission,
  matchSubmission,
} from "./deployment-dispatch";
import { checkServiceCreations, CreationLimit } from "./project-definitions";
import { commitId } from "./production-source";

const framework = Schema.Struct({
  framework: Schema.NonEmptyString,
  rootDirectory: Schema.NonEmptyString,
  installCommand: Schema.NonEmptyString,
  buildCommand: Schema.NonEmptyString,
  startCommand: Schema.NonEmptyString,
  outputDirectory: Schema.NonEmptyString,
  port: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export const DeploymentRequest = Schema.Struct({
  submissionId: Schema.optional(Schema.String.check(Schema.isUUID())),
  repoId: Schema.Int.check(Schema.isGreaterThan(0)),
  repo: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
  branch: Schema.optional(Schema.Trim.check(Schema.isMinLength(1))),
  projectName: Schema.optional(
    Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  ),
  frameworkConfig: Schema.optional(framework),
  envVars: Schema.optional(
    Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
  ),
});
type DeploymentRequest = typeof DeploymentRequest.Type;

const linkedRepository = Schema.Struct({
  id: Schema.Int,
  name: Schema.NonEmptyString,
  owner: Schema.Struct({ id: Schema.Int, login: Schema.NonEmptyString }),
});
const head = Schema.Struct({ sha: commitId });
const missingApp = () =>
  new SubmissionError({ code: "NOT_FOUND", message: "App not found" });
const missingRepository = () =>
  new SubmissionError({ code: "BAD_REQUEST", message: "Repository not found" });
const commitUnavailable = () =>
  new SubmissionError({
    code: "BAD_GATEWAY",
    message: "Unable to get repository commit",
  });

function setupError(cause: unknown) {
  if (cause instanceof InstallationChanged) return missingRepository();
  if (cause instanceof CreationLimit) {
    return new SubmissionError({
      code: "TOO_MANY_REQUESTS",
      message: cause.message,
    });
  }
  return admissionError(
    cause,
    "Unable to initialize project. Check your projects before retrying.",
  );
}

function operation<A>(call: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: call,
    catch: (cause) => admissionError(cause),
  });
}

const imports = {
  existing: matchSubmission,
  dispatch: handOffSubmission,
  load: loadSubmission,
  application: (repoId: number, userId: string) =>
    operation(() => getAppByRepoId(repoId, userId)),
  app: (appId: number, userId: string) =>
    operation(() => getUserApp(appId, userId)),
  previouslyLinked: (repoId: number, userId: string) =>
    operation(() => hasUserAppForRepo(repoId, userId)),
  active: (appId: number, userId: string) =>
    operation(() => getActiveApp(appId, userId)),
  // Once Drizzle enters a transaction, wait for commit or rollback and release
  // before ending the request. A lost HTTP response can replay the same ID.
  create: (input: Parameters<typeof createProjectImport>[0]) =>
    Effect.tryPromise({
      try: () => createProjectImport(input),
      catch: setupError,
    }).pipe(Effect.uninterruptible),
  admit: (
    input: Parameters<typeof admitDeploymentEffect>[0],
    submission: Submission,
    installationId: number,
  ) =>
    admitDeploymentEffect(input, submission, installationId).pipe(
      Effect.mapError((cause) =>
        cause instanceof InstallationChanged
          ? missingRepository()
          : admissionError(cause),
      ),
    ),
};

export class ProjectImports extends Context.Service<
  ProjectImports,
  typeof imports
>()("web/services/ProjectImports") {
  static readonly layer = Layer.succeed(ProjectImports, imports);
}

type LinkedApp = {
  userId: string;
  appId: number;
  repoId: number;
  branch: string;
  submission: Submission;
};

const deployLinked = Effect.fn("deployLinked")(function* (
  params: LinkedApp,
  selection?: DeploymentRequest,
) {
  const store = yield* ProjectImports;
  const provider = yield* Github;
  const { userId, repoId, appId, branch, submission } = params;
  const active = yield* store.active(appId, userId);
  if (!active || active.repoId !== repoId) {
    return yield* missingApp();
  }

  const installation = yield* provider.forOwner(userId);
  const denied = () =>
    new SubmissionError({
      code: "BAD_GATEWAY",
      message: "Unable to access the connected GitHub repository.",
    });
  const response = yield* installation
    .linked(repoId)
    .pipe(Effect.mapError(denied));
  const repository = yield* Schema.decodeUnknownEffect(linkedRepository)(
    response.data,
  ).pipe(Effect.mapError(denied));
  if (
    repository.id !== repoId ||
    repository.owner.id !== installation.user.id ||
    (selection && !matchesSelection(repository, selection))
  ) {
    return yield* missingRepository();
  }

  const commit = yield* resolveCommit(installation, repository, branch);
  const current = yield* store.active(appId, userId);
  if (!current || current.repoId !== repoId) {
    return yield* missingApp();
  }

  return yield* store.admit(
    {
      appId,
      branch,
      commit,
      createdBy: userId,
      userId,
      repoId,
      env: "production",
    },
    submission,
    installation.installationId,
  );
});

function matchesSelection(
  repository: typeof linkedRepository.Type,
  input: DeploymentRequest,
) {
  return (
    repository.id === input.repoId &&
    repository.owner.login.toLowerCase() === input.owner.toLowerCase() &&
    repository.name.toLowerCase() === input.repo.toLowerCase()
  );
}

const resolveCommit = Effect.fn("resolveCommit")(function* (
  installation: GithubInstallation,
  repository: typeof linkedRepository.Type,
  branch: string,
) {
  const response = yield* installation
    .commit(repository.owner.login, repository.name, branch)
    .pipe(Effect.mapError(commitUnavailable));
  const commit = yield* Schema.decodeUnknownEffect(head)(response.data).pipe(
    Effect.mapError(commitUnavailable),
  );
  return commit.sha;
});

const firstImport = Effect.fn("firstImport")(function* (
  submission: Submission,
  input: DeploymentRequest,
) {
  const store = yield* ProjectImports;
  const provider = yield* Github;
  const { userId } = submission;
  if (yield* store.previouslyLinked(input.repoId, userId)) {
    return yield* missingApp();
  }
  if (!input.frameworkConfig) {
    return yield* new SubmissionError({
      code: "BAD_REQUEST",
      message: "Framework configuration is required for first time deployment",
    });
  }

  // A public repository can be readable without belonging to this installation.
  const installation = yield* provider
    .repositories(userId)
    .pipe(Effect.mapError(missingRepository));
  const repository = installation.repositories.find((item) =>
    matchesSelection(item, input),
  );
  if (!repository) {
    return yield* missingRepository();
  }
  const branch = input.branch ?? repository.default_branch;
  const commit = yield* resolveCommit(installation, repository, branch);
  const envVars = yield* Effect.try({
    try: () =>
      (input.envVars ?? []).map(({ key, value }) => ({
        key,
        encryptedValue: encrypt(value),
      })),
    catch: setupError,
  });
  yield* store.create({
    checkServiceCreations,
    submission,
    userId,
    installationId: installation.installationId,
    repoId: repository.id,
    projectName:
      input.projectName ?? `${repository.name.toLowerCase()}-project`,
    appName: repository.name.toLowerCase().replace(" ", "-"),
    branch,
    commit,
    frameworkConfig: input.frameworkConfig,
    envVars,
  });
});

export const deployRepository = Effect.fn("deployRepository")(function* (
  userId: string,
  input: DeploymentRequest,
) {
  const store = yield* ProjectImports;
  // Keep the legacy field order and default values in the persisted request HMAC.
  const {
    submissionId,
    repoId,
    repo,
    owner,
    branch,
    projectName,
    frameworkConfig,
    envVars = [],
  } = input;
  const request = {
    repoId,
    repo,
    owner,
    branch,
    projectName,
    frameworkConfig,
    envVars,
  };
  const submission = yield* Effect.try({
    try: () =>
      deploymentSubmission(userId, submissionId, {
        operation: "deploy",
        ...request,
      }),
    catch: (cause) => admissionError(cause),
  });
  if (yield* store.existing(submission)) {
    return yield* store.dispatch(submission);
  }

  const app = yield* store.application(input.repoId, userId);
  if (app) {
    if (!input.branch) {
      return yield* new SubmissionError({
        code: "BAD_REQUEST",
        message: "Branch is required",
      });
    }
    yield* deployLinked(
      {
        submission,
        userId,
        repoId: input.repoId,
        branch: input.branch,
        appId: app.id,
      },
      input,
    );
  } else {
    yield* firstImport(submission, input);
  }
  return yield* store.dispatch(submission);
});

export const importLayer = Layer.mergeAll(
  ProjectImports.layer,
  Github.layer,
  DeploymentHost.layer,
);

export const redeploy = Effect.fn("redeploy")(function* (
  userId: string,
  appId: number,
  submissionId?: string,
) {
  const store = yield* ProjectImports;
  const app = yield* store.app(appId, userId);
  if (!app) return yield* missingApp();
  const submission = yield* Effect.try({
    try: () =>
      deploymentSubmission(userId, submissionId, {
        operation: "redeploy",
        appId,
      }),
    catch: (cause) => admissionError(cause),
  });
  // A committed replay is independent of the current head and installation.
  if (!(yield* store.existing(submission))) {
    const previous = [...app.deployments].sort((a, b) => b.id - a.id)[0];
    if (!previous) {
      return yield* new SubmissionError({
        code: "BAD_REQUEST",
        message: "This app has no previous deployment to redeploy.",
      });
    }
    yield* deployLinked({
      submission,
      userId,
      appId,
      repoId: app.repoId,
      branch: previous.branch,
    });
  }
  return yield* store.dispatch(submission);
});

// Promise adapter for linked application admission.
export function redeployApp(params: LinkedApp) {
  return Effect.runPromise(
    deployLinked(params).pipe(
      Effect.provide(importLayer),
      Effect.mapError(deploymentError),
    ),
  );
}
