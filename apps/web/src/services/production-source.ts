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
import {
  readSources,
  SourceSettings,
  SourceUnavailable,
} from "./source-selection";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

export { commitId, SourceUnavailable } from "./source-selection";

export const ProductionSource = Schema.Struct({
  projectId: ProjectId,
  serviceId: Schema.String.check(Schema.isUUID()),
  ...SourceSettings.fields,
});

type SourceInput = typeof ProductionSource.Type;

export class SourceChanged extends Schema.TaggedError<SourceChanged>()(
  "SourceChanged",
  {},
) {}

export const readSource = Effect.fn("readSource")(function* (
  userId: string,
  input: SourceInput,
) {
  const { sources, ...installation } = yield* readSources(userId, [input]);
  const [source] = sources;
  if (!source) return yield* new SourceUnavailable();
  return { ...installation, source };
});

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
