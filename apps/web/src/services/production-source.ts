import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, desc, eq, isNull, ne } from "@repo/database/drizzle-orm";
import {
  GithubAppInstallations,
  Projects,
  ProjectServices,
} from "@repo/database/schema";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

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

export const ProductionSource = Schema.Struct({
  projectId: ProjectId,
  serviceId: Schema.String.check(Schema.isUUID()),
  repoId: Schema.Int.check(Schema.isGreaterThan(0)),
  branch: Schema.NullOr(branchName),
  rootDirectory: Schema.Trim.check(
    Schema.isMaxLength(512),
    Schema.isPattern(/^[^\\:\p{Cc}\p{Zl}\p{Zp}]+$/u),
    Schema.makeFilter(
      (path) => !path.startsWith("/") && !path.split("/").includes(".."),
    ),
  ),
  installCommand: command,
  buildCommand: command,
  startCommand: command,
  port: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  ),
});

type SourceInput = typeof ProductionSource.Type;

export class SourceUnavailable extends Schema.TaggedError<SourceUnavailable>()(
  "SourceUnavailable",
  {},
) {}

export class SourceChanged extends Schema.TaggedError<SourceChanged>()(
  "SourceChanged",
  {},
) {}

// Git uses the all-zero object ID to signal a deleted ref.
export const commitId = Schema.String.check(
  Schema.isPattern(/^(?!0{40})[a-f0-9]{40}$/),
);
const decodeBranch = Schema.decodeUnknownSync(
  Schema.Struct({ name: branchName, commit: Schema.Struct({ sha: commitId }) }),
);

export async function resolveSource(userId: string, input: SourceInput) {
  // Listing or retiring a project does not require GitHub configuration.
  const { installationRepositories } = await import("./github");
  // An installation token may also read public repositories outside the installation.
  const { octokit, installationId, repositories, verifiedApp } =
    await installationRepositories(userId);
  const repository = repositories.find((item) => item.id === input.repoId);
  if (!repository) {
    throw new SourceUnavailable();
  }

  const owner = repository.owner.login;
  const repo = repository.name;
  const branch = input.branch ?? repository.default_branch;

  const response = await octokit.request(
    "GET /repos/{owner}/{repo}/branches/{branch}",
    {
      owner,
      repo,
      branch,
    },
  );
  const head = decodeBranch(response.data);
  if (head.name !== branch) {
    throw new SourceUnavailable();
  }

  const commit = await octokit.request(
    "GET /repos/{owner}/{repo}/commits/{ref}",
    {
      owner,
      repo,
      ref: head.commit.sha,
    },
  );
  if (commit.data.sha !== head.commit.sha) {
    throw new SourceUnavailable();
  }

  return {
    verifiedApp,
    installationId,
    source: {
      repoId: repository.id,
      repository: owner + "/" + repo,
      branch: input.branch,
      resolvedBranch: head.name,
      commit: head.commit.sha,
      rootDirectory: input.rootDirectory,
      installCommand: input.installCommand,
      buildCommand: input.buildCommand,
      startCommand: input.startCommand,
      ...(input.port !== undefined && { port: input.port }),
    },
  };
}

export const saveProductionSource = Effect.fn("saveProductionSource")(
  function* (userId: string, input: SourceInput) {
    const service = and(
      eq(ProjectServices.id, input.serviceId),
      eq(ProjectServices.projectId, input.projectId),
      eq(ProjectServices.createdBy, userId),
      isNull(ProjectServices.retirement),
      ne(ProjectServices.kind, "database"),
      input.port !== undefined ? ne(ProjectServices.kind, "job") : undefined,
    );
    const selection = {
      source: ProjectServices.source,
      lastPushId: ProjectServices.lastPushId,
    };
    const [owned] = yield* Effect.tryPromise({
      try: () =>
        database
          .select(selection)
          .from(ProjectServices)
          .innerJoin(Projects, eq(Projects.id, ProjectServices.projectId))
          .where(
            and(
              service,
              eq(Projects.userId, userId),
              eq(Projects.resourceStatus, "active"),
            ),
          ),
      catch: () => new DefinitionUnavailable(),
    });
    if (!owned) {
      return yield* new ProjectUnavailable();
    }

    // Keep GitHub requests outside the transaction. Both ownership and the
    // owner's current GitHub connection can change while they are in flight.
    const resolved = yield* Effect.tryPromise({
      try: () =>
        resolveSource(userId, {
          ...input,
          port: input.port ?? owned.source?.port,
        }),
      catch: () => new SourceUnavailable(),
    }).pipe(
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.fail(new SourceUnavailable()),
      }),
    );

    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          await lockProject(tx, userId, input.projectId);
          const [connection] = await tx
            .select({ installationId: GithubAppInstallations.installationId })
            .from(GithubAppInstallations)
            .where(
              and(
                eq(GithubAppInstallations.userId, userId),
                eq(GithubAppInstallations.resourceStatus, "active"),
              ),
            )
            .orderBy(desc(GithubAppInstallations.id))
            .limit(1)
            .for("share");
          if (connection?.installationId !== resolved.installationId) {
            throw new SourceUnavailable();
          }

          // A push can advance the desired commit while the current source
          // stays pinned to an active build. Check both under the same lock.
          const [current] = await tx
            .select(selection)
            .from(ProjectServices)
            .where(service)
            .for("update");
          if (!current) {
            throw new ProjectUnavailable();
          }
          if (!isDeepStrictEqual(current, owned)) {
            throw new SourceChanged();
          }

          const [saved] = await tx
            .update(ProjectServices)
            .set({ source: resolved.source })
            .where(service)
            .returning({ id: ProjectServices.id });
          if (!saved) {
            throw new ProjectUnavailable();
          }

          return saved;
        }),
      catch: (cause) =>
        cause instanceof ProjectUnavailable ||
        cause instanceof SourceChanged ||
        cause instanceof SourceUnavailable
          ? cause
          : new DefinitionUnavailable(),
    });
  },
);
