import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  InstallationChanged,
  lockUserInstallation,
} from "@repo/database/access-layer/github.dal";
import { and, eq, isNull, ne } from "@repo/database/drizzle-orm";
import { Projects, ProjectServices } from "@repo/database/schema";
import { validNodeRequest } from "./publication/node-runtime";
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
const decodeBranch = Schema.decodeUnknownEffect(
  Schema.Struct({ name: branchName, commit: Schema.Struct({ sha: commitId }) }),
);

export const readSource = Effect.fn("readSource")(
  function* (userId: string, input: SourceInput) {
    // Keep the provider lazy for project and worker callers without GitHub configuration.
    const { Github } = yield* Effect.tryPromise(() => import("./github"));
    const resolve = Effect.gen(function* () {
      const provider = yield* Github;
      const installation = yield* provider.repositories(userId);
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
        verifiedApp: installation.verifiedApp,
        installationId: installation.installationId,
        source: {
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
        },
      };
    });
    return yield* resolve.pipe(Effect.provide(Github.layer));
  },
  Effect.timeout("15 seconds"),
  Effect.mapError(() => new SourceUnavailable()),
);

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
    const resolved = yield* readSource(userId, {
      ...input,
      port: input.port ?? owned.source?.port,
      nodeVersion: input.nodeVersion ?? owned.source?.nodeVersion,
    });

    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          await lockProject(tx, userId, input.projectId);
          await lockUserInstallation(tx, userId, resolved.installationId);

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
          : cause instanceof InstallationChanged
            ? new SourceUnavailable()
            : new DefinitionUnavailable(),
    }).pipe(Effect.uninterruptible);
  },
);
