import "server-only";
import { createHash, randomBytes } from "node:crypto";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { App, Octokit, RequestError } from "octokit";
import {
  completeUserGithubConnection,
  getPendingUserGithubConnection,
  getUserAppInstall,
  startUserGithubConnection,
} from "@repo/database/access-layer/github.dal";
import env from "@/env/vars";
import { FRAMEWORK_PRESETS } from "@/constants/frameworks";
import type { Repository } from "@/models/repositories";

export class GithubError extends Schema.TaggedError<GithubError>()(
  "GithubError",
  {
    code: Schema.Literals([
      "BAD_REQUEST",
      "BAD_GATEWAY",
      "NOT_FOUND",
      "FORBIDDEN",
      "PRECONDITION_FAILED",
      "INTERNAL_SERVER_ERROR",
    ]),
    message: Schema.String,
  },
) {}

const unavailable = (message = "Unable to verify GitHub installation.") =>
  new GithubError({ code: "BAD_GATEWAY", message });

const invalidState = () =>
  new GithubError({
    code: "BAD_REQUEST",
    message:
      "Invalid or expired GitHub connection. Start Connect Github again.",
  });

const appMismatch = () =>
  new GithubError({
    code: "FORBIDDEN",
    message:
      "This GitHub installation is not accessible to the authorized GitHub user.",
  });

const hashState = (state: string) =>
  createHash("sha256").update(state).digest("hex");

const id = Schema.Int.check(Schema.isGreaterThan(0));
const account = Schema.Struct({ id, login: Schema.NonEmptyString });
const appDetails = Schema.Struct({ id, name: Schema.NonEmptyString });
const installation = Schema.Struct({
  id,
  app_id: id,
  account,
  suspended_at: Schema.optional(Schema.NullOr(Schema.String)),
  suspended_by: Schema.optional(Schema.NullOr(Schema.ObjectKeyword)),
});
const accessible = Schema.Array(
  Schema.Struct({
    id,
    app_id: id,
    account: Schema.optional(Schema.NullOr(account)),
    suspended_at: Schema.NullOr(Schema.String),
  }),
);
const repository = Schema.Struct({
  id,
  name: Schema.NonEmptyString,
  owner: account,
  default_branch: Schema.NonEmptyString,
  private: Schema.optional(Schema.Boolean),
  html_url: Schema.optional(Schema.NonEmptyString),
  updated_at: Schema.optional(Schema.NullOr(Schema.String)),
  created_at: Schema.optional(Schema.NullOr(Schema.String)),
});
const repositoryList = Schema.Array(repository);
const files = Schema.Array(Schema.Struct({ name: Schema.NonEmptyString }));
const packageFile = Schema.Struct({ content: Schema.String });
const dependencies = Schema.optional(
  Schema.Record(Schema.String, Schema.String),
);
const packageJson = Schema.fromJsonString(
  Schema.Struct({
    dependencies,
    devDependencies: dependencies,
  }),
);

const installationId = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/))
  .pipe(Schema.decodeTo(Schema.NumberFromString))
  .check(Schema.isInt());
const connectionState = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}(?:\.[1-9]\d{0,15})?$/),
);

export const GithubAuthorization = Schema.Struct({
  installationId: Schema.optionalKey(installationId),
  state: Schema.optionalKey(connectionState),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.installationId === undefined) === (input.state === undefined),
  ),
);

export const GithubCallback = Schema.Struct({
  installationId: Schema.optionalKey(installationId),
  state: connectionState,
  code: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
});

function connection<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () =>
      new GithubError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Unable to get app installation",
      }),
  });
}

function githubRequest<A>(
  call: () => PromiseLike<A>,
  message?: string,
  notFound?: GithubError,
) {
  return Effect.tryPromise({
    try: call,
    catch: (error) => {
      if (notFound && error instanceof RequestError && error.status === 404) {
        return notFound;
      }
      return unavailable(message);
    },
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(unavailable(message)),
    }),
  );
}

function userAuthorization() {
  const {
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: clientSecret,
  } = env.variables;
  if (!clientId || !clientSecret) {
    return Effect.fail(
      new GithubError({
        code: "PRECONDITION_FAILED",
        message:
          "GitHub user authorization is not configured. Contact the operator.",
      }),
    );
  }
  return Effect.succeed({ clientId, clientSecret });
}

function github(signal: AbortSignal) {
  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_SLUG: slug,
  } = env.variables;
  // Bind the signal at the SDK transport, including OAuth, token acquisition
  // and follow-up pages. Never log provider request options or diagnostics.
  const transport = (input: string, init: RequestInit) => {
    const url = new URL(input);
    const exchange =
      init.method === "POST" &&
      url.href === "https://github.com/login/oauth/access_token";
    if (!exchange && url.origin !== "https://api.github.com") {
      throw unavailable();
    }
    return fetch(input, { ...init, redirect: "error", signal });
  };
  const client = Octokit.defaults({
    request: { fetch: transport },
    retry: { enabled: false },
    throttle: { enabled: false },
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  });

  const authorize = Effect.fn("Github.authorize")(function* (
    requestedId: number | undefined,
    code: string,
  ) {
    const oauth = yield* userAuthorization();
    const choices = yield* githubRequest(async () => {
      const app = new App({ appId, privateKey, oauth, Octokit: client });
      const user = await app.oauth.getUserOctokit({ code });
      const matches: { id: number; login: string }[] = [];
      for await (const page of user.paginate.iterator(
        "GET /user/installations",
        { per_page: 100 },
      )) {
        const entries = Schema.decodeUnknownSync(accessible)(page.data);
        for (const item of entries) {
          if (item.app_id !== appId || item.suspended_at !== null) continue;
          if (requestedId && item.id !== requestedId) continue;
          matches.push({
            id: item.id,
            login: item.account?.login ?? "Installation " + item.id,
          });
          if (requestedId) return matches;
        }
      }
      return matches;
    }, "Unable to verify GitHub authorization. Start Connect Github again.");
    if (!choices.length) {
      return yield* appMismatch();
    }
    return choices;
  });

  const open = Effect.fn("Github.open")(function* (installationId: number) {
    const octokit = yield* githubRequest(() =>
      new App({ appId, privateKey, Octokit: client }).getInstallationOctokit(
        installationId,
      ),
    );
    const [app, details] = yield* Effect.all(
      [
        githubRequest(
          () => octokit.request("GET /apps/{app_slug}", { app_slug: slug }),
          undefined,
          new GithubError({
            code: "NOT_FOUND",
            message: "Github App is not installed.",
          }),
        ),
        githubRequest(() =>
          octokit.request("GET /app/installations/{installation_id}", {
            installation_id: installationId,
          }),
        ),
      ],
      { concurrency: 2 },
    );
    const installed = yield* Schema.decodeUnknownEffect(appDetails)(
      app.data,
    ).pipe(Effect.mapError(() => unavailable()));
    const current = yield* Schema.decodeUnknownEffect(installation)(
      details.data,
    ).pipe(Effect.mapError(() => unavailable()));
    const verifiedApp =
      installed.id === appId &&
      current.id === installationId &&
      current.app_id === appId;
    if (!verifiedApp) {
      return yield* appMismatch();
    }
    if (current.suspended_at || current.suspended_by) {
      return yield* new GithubError({
        code: "FORBIDDEN",
        message: "The GitHub App installation is suspended.",
      });
    }
    return {
      installationId,
      verifiedApp,
      appName: installed.name,
      user: current.account,
      list: githubRequest(() =>
        octokit.paginate("GET /installation/repositories", { per_page: 100 }),
      ),
      linked: (repositoryId: number) =>
        githubRequest(() =>
          octokit.request("GET /repositories/{repository_id}", {
            repository_id: repositoryId,
          }),
        ),
      commit: (owner: string, repo: string, ref: string) =>
        githubRequest(() =>
          octokit.request("GET /repos/{owner}/{repo}/commits/{ref}", {
            owner,
            repo,
            ref,
          }),
        ),
      branch: (owner: string, repo: string, branch: string) =>
        githubRequest(() =>
          octokit.request("GET /repos/{owner}/{repo}/branches/{branch}", {
            owner,
            repo,
            branch,
          }),
        ),
      framework: (owner: string, repo: string, branch: string) =>
        detectFramework(octokit, owner, repo, branch),
    };
  });

  const forOwner = Effect.fn("Github.forOwner")(function* (userId: string) {
    const saved = yield* connection(() => getUserAppInstall(userId));
    if (!saved?.installationId) {
      return yield* new GithubError({
        code: "BAD_REQUEST",
        message: saved
          ? "App Installation Id Not Found"
          : "App Installation Not Found",
      });
    }
    return yield* open(saved.installationId);
  });

  const repositories = Effect.fn("Github.repositories")(function* (
    userId: string,
  ) {
    const current = yield* forOwner(userId);
    const entries = yield* current.list;
    const list = yield* Schema.decodeUnknownEffect(repositoryList)(
      entries,
    ).pipe(Effect.mapError(() => unavailable()));
    return {
      ...current,
      repositories: list.filter((item) => item.owner.id === current.user.id),
    };
  });

  return { authorize, open, forOwner, repositories };
}

export class Github extends Context.Service<
  Github,
  ReturnType<typeof github>
>()("web/services/Github") {
  static readonly layer = Layer.effect(
    Github,
    Effect.gen(function* () {
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      return github(controller.signal);
    }),
  );
}

export type GithubInstallation = Effect.Success<
  ReturnType<Github["Service"]["forOwner"]>
>;

export const startConnection = Effect.fn("startConnection")(function* (
  userId: string,
  authorization?: typeof GithubAuthorization.Type,
) {
  const { clientId } = yield* userAuthorization();
  if (authorization?.state) {
    const digest = hashState(authorization.state);
    const pending = yield* connection(() =>
      getPendingUserGithubConnection(userId, digest),
    );
    if (!pending) return yield* invalidState();
  }

  const nonce = yield* Effect.try({
    try: () => randomBytes(32).toString("hex"),
    catch: () => unavailable(),
  });
  // An OAuth-only return has no installation_id. Bind an explicit choice
  // to the new one-time state, then check it again with the user token.
  const state = authorization?.installationId
    ? nonce + "." + authorization.installationId
    : nonce;
  const expires = DateTime.add(yield* DateTime.now, { minutes: 15 });
  yield* connection(() =>
    startUserGithubConnection(
      userId,
      hashState(state),
      DateTime.toDateUtc(expires),
    ),
  ).pipe(Effect.uninterruptible);
  const url = authorization
    ? new URL("https://github.com/login/oauth/authorize")
    : new URL(
        "https://github.com/apps/" +
          env.variables.GITHUB_APP_SLUG +
          "/installations/new",
      );
  if (authorization) {
    url.searchParams.set("client_id", clientId);
    url.searchParams.set(
      "redirect_uri",
      new URL("/connect/github", env.variables.NEXT_PUBLIC_WORKOS_REDIRECT_URI)
        .href,
    );
  }
  url.searchParams.set("state", state);
  return {
    url: url.href,
    redirect: true,
    message: "Redirecting to Github App Install Wizard.",
  };
});

export const verifyConnection = Effect.fn("verifyConnection")(function* (
  userId: string,
  input: typeof GithubCallback.Type,
) {
  const digest = hashState(input.state);
  const pending = yield* connection(() =>
    getPendingUserGithubConnection(userId, digest),
  );
  if (!pending) {
    return yield* invalidState();
  }

  const [, chosen] = input.state.split(".");
  if (
    chosen &&
    input.installationId &&
    Number(chosen) !== input.installationId
  ) {
    return yield* appMismatch();
  }
  const provider = yield* Github;
  const choices = yield* provider.authorize(
    chosen ? Number(chosen) : input.installationId,
    input.code,
  );
  const [only] = choices;
  if (!only || choices.length !== 1) {
    return { app: null, choices };
  }
  const { appName } = yield* provider.open(only.id);
  const completed = yield* connection(() =>
    completeUserGithubConnection(userId, digest, only.id),
  ).pipe(Effect.uninterruptible);
  if (!completed.length) {
    return yield* invalidState();
  }
  return { message: "Github Connected!", app: appName };
});

const summary = Effect.fnUntraced(function* (
  repo: typeof repository.Type,
): Effect.fn.Return<Repository, GithubError> {
  const date = repo.updated_at ?? repo.created_at;
  if (
    repo.private === undefined ||
    !repo.html_url ||
    !URL.canParse(repo.html_url)
  ) {
    return yield* unavailable();
  }
  const url = new URL(repo.html_url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return yield* unavailable();
  }
  const updatedAt = date ? Date.parse(date) : 0;
  if (!Number.isFinite(updatedAt)) {
    return yield* unavailable();
  }
  return {
    id: repo.id,
    defaultBranch: repo.default_branch,
    name: repo.name,
    owner: { id: repo.owner.id, name: repo.owner.login },
    private: repo.private,
    slug: repo.html_url.split("/").at(-1) ?? repo.name,
    updatedAt,
    url: repo.html_url,
  };
});

export const getGithubRepositories = Effect.fn("getGithubRepositories")(
  function* (userId: string) {
    const provider = yield* Github;
    const { repositories, user } = yield* provider.repositories(userId);
    const repos = yield* Effect.forEach(repositories, summary);
    repos.sort((a, b) => b.updatedAt - a.updatedAt);
    return {
      account: user.login,
      total_count: repos.length,
      repositories: repos,
    };
  },
  Effect.mapError((error) =>
    error.code === "BAD_REQUEST" ||
    error.code === "FORBIDDEN" ||
    error.code === "NOT_FOUND"
      ? error
      : unavailable("Unable to load GitHub repositories."),
  ),
);

const detectFramework = Effect.fn("detectFramework")(function* (
  octokit: Octokit,
  owner: string,
  repo: string,
  branch: string,
) {
  const presets = FRAMEWORK_PRESETS("github");
  const contents = (path: string) =>
    githubRequest(
      () =>
        octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
          owner,
          repo,
          path,
          ref: branch,
        }),
      "Unable to inspect the repository.",
    );
  const root = yield* contents("");
  if (!Array.isArray(root.data)) {
    return presets.unknown;
  }
  const entries = yield* Schema.decodeUnknownEffect(files)(root.data).pipe(
    Effect.mapError(() => unavailable("Unable to inspect the repository.")),
  );
  const names = new Set(entries.map((file) => file.name));
  if (names.has("Dockerfile")) {
    return presets.docker;
  }
  if (!names.has("package.json")) {
    return presets.unknown;
  }

  const manifest = yield* contents("package.json");
  if (!Schema.is(packageFile)(manifest.data)) {
    return presets.node;
  }
  const text = Buffer.from(manifest.data.content, "base64").toString("utf8");
  const parsed = yield* Schema.decodeUnknownEffect(packageJson)(text).pipe(
    Effect.mapError(() => unavailable("Unable to inspect the repository.")),
  );
  const deps = { ...parsed.dependencies, ...parsed.devDependencies };
  if (deps.next || names.has("next.config.js") || names.has("next.config.ts")) {
    return presets.nextjs;
  }
  if (deps.vite || names.has("vite.config.ts") || names.has("vite.config.js")) {
    return presets.vite;
  }
  if (deps.react || deps["react-scripts"]) {
    return presets.react;
  }
  return presets.unknown;
});

export const inspectRepository = Effect.fn("inspectRepository")(function* (
  userId: string,
  input: { repo: string; branch: string } & (
    | { repoId: string }
    | { owner: string }
  ),
) {
  const provider = yield* Github;
  const { framework, repositories } = yield* provider.repositories(userId);
  const found = repositories.find(
    (item) =>
      item.name.toLowerCase() === input.repo.toLowerCase() &&
      ("repoId" in input
        ? String(item.id) === input.repoId
        : item.owner.login.toLowerCase() === input.owner.toLowerCase()),
  );
  if (!found) {
    return yield* new GithubError({
      code: "NOT_FOUND",
      message: "Repository not found.",
    });
  }
  const selected = yield* summary(found);
  const frameworkPreset = yield* framework(
    found.owner.login,
    found.name,
    input.branch,
  );
  return { repository: selected, frameworkPreset };
});
