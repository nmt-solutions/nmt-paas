import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Github } from "./github";
import { validNodeRequest } from "./publication/node-runtime";

const command = Schema.Trim.check(
  Schema.isMaxLength(1024),
  Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u),
);

const branchName = Schema.NonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^[^\s\p{Cc}\\]+$/u),
  Schema.makeFilter((branch) =>
    branch
      .split("/")
      .every(
        (part) =>
          part.length > 0 && !part.startsWith(".") && !part.includes(".."),
      ),
  ),
);

export const SourceSelection = Schema.Struct({
  repoId: Schema.Int.check(Schema.isGreaterThan(0)),
  branch: Schema.NullOr(branchName),
  rootDirectory: Schema.Trim.check(
    Schema.isMaxLength(512),
    Schema.isPattern(/^[^\\:\p{Cc}\p{Zl}\p{Zp}]+$/u),
    Schema.makeFilter(
      (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    ),
  ),
});

export const SourceSettings = Schema.Struct({
  ...SourceSelection.fields,
  nodeVersion: Schema.optionalKey(
    Schema.Trim.check(
      Schema.isMaxLength(128),
      Schema.makeFilter((value) => value === "" || validNodeRequest(value)),
    ),
  ),
  installCommand: command,
  buildCommand: command,
  startCommand: command,
  port: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  ),
});

export class SourceUnavailable extends Schema.TaggedError<SourceUnavailable>()(
  "SourceUnavailable",
  {},
) {}

// Git uses the all-zero object ID to signal a deleted ref.
export const commitId = Schema.String.check(
  Schema.isPattern(/^(?!0{40})[a-f0-9]{40}$/),
);
const decodeBranch = Schema.decodeUnknownEffect(
  Schema.Struct({ name: branchName, commit: Schema.Struct({ sha: commitId }) }),
);

type Installation = Effect.Success<
  ReturnType<Github["Service"]["repositories"]>
>;

const resolveSource = Effect.fnUntraced(function* (
  installation: Installation,
  input: typeof SourceSettings.Type | undefined,
) {
  if (!input) return undefined;
  const repository = installation.repositories.find(
    (item) => item.id === input.repoId,
  );
  if (!repository) {
    return yield* new SourceUnavailable();
  }

  const owner = repository.owner.login;
  const repo = repository.name;
  const branch = input.branch ?? repository.default_branch;

  const response = yield* installation.branch(owner, repo, branch);
  const head = yield* decodeBranch(response.data);
  if (head.name !== branch) {
    return yield* new SourceUnavailable();
  }

  const commit = yield* installation.commit(owner, repo, head.commit.sha);
  if (commit.data?.sha !== head.commit.sha) {
    return yield* new SourceUnavailable();
  }

  return {
    repoId: repository.id,
    repository: owner + "/" + repo,
    branch: input.branch,
    resolvedBranch: head.name,
    commit: head.commit.sha,
    rootDirectory: input.rootDirectory,
    ...(input.nodeVersion && { nodeVersion: input.nodeVersion }),
    installCommand: input.installCommand,
    buildCommand: input.buildCommand,
    startCommand: input.startCommand,
    ...(input.port !== undefined && { port: input.port }),
  };
});

// A project may use the same installation for several services. Read the
// allowed repositories once, then verify each branch before any DB writes.
export const readSources = Effect.fn("readSources")(
  function* (
    userId: string,
    inputs: readonly (typeof SourceSettings.Type | undefined)[],
  ) {
    const { Github } = yield* Effect.tryPromise(() => import("./github"));
    const resolve = Effect.gen(function* () {
      const provider = yield* Github;
      const installation = yield* provider.repositories(userId);
      const sources = yield* Effect.forEach(
        inputs,
        (input) => resolveSource(installation, input),
        { concurrency: 3 },
      );

      return {
        verifiedApp: installation.verifiedApp,
        installationId: installation.installationId,
        sources,
      };
    });
    return yield* resolve.pipe(Effect.provide(Github.layer));
  },
  Effect.timeout("15 seconds"),
  Effect.mapError(() => new SourceUnavailable()),
);
