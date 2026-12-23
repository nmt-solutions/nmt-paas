import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, inArray, or } from "@repo/database/drizzle-orm";
import {
  ProjectServices as services,
  ServiceBindings as bindings,
} from "@repo/database/schema";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

const id = Schema.String.check(Schema.isUUID());

export const BindingSource = Schema.Struct({
  projectId: ProjectId,
  serviceId: id,
});

export const BindingChange = Schema.Struct({
  ...BindingSource.fields,
  environmentId: id,
  targetId: id,
  port: Schema.Literals([8080, 5432]),
  enabled: Schema.Boolean,
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export class BindingConflict extends Schema.TaggedError<BindingConflict>()(
  "BindingConflict",
  {},
) {}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

async function connections(
  tx: Transaction,
  ownerId: string,
  input: typeof BindingSource.Type,
) {
  const { projectId, serviceId } = input;
  const { environmentId } = await lockProject(tx, ownerId, projectId);
  const members = await tx
    .select({ id: services.id, name: services.name, kind: services.kind })
    .from(services)
    .where(
      and(
        eq(services.projectId, projectId),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        or(
          eq(services.id, serviceId),
          inArray(services.kind, ["backend", "database"]),
        ),
      ),
    )
    .for("share");
  const source = members.find((member) => member.id === serviceId);
  if (!source || source.kind === "database") {
    throw new ProjectUnavailable();
  }

  const scope = { ownerId, projectId, environmentId, sourceId: serviceId };
  const saved = await tx
    .select()
    .from(bindings)
    .where(
      and(
        eq(bindings.ownerId, ownerId),
        eq(bindings.projectId, projectId),
        eq(bindings.environmentId, environmentId),
        eq(bindings.sourceId, serviceId),
      ),
    );

  const targets = members
    .filter((member) => member.id !== serviceId)
    .map((target) => {
      const port = target.kind === "database" ? 5432 : 8080;
      const binding = saved.find(
        (item) => item.targetId === target.id && item.port === port,
      );
      return {
        id: target.id,
        name: target.name,
        kind: target.kind,
        port,
        enabled: binding?.enabled ?? false,
        verifiedAt: binding?.enabled ? binding.verifiedAt : null,
        version: binding?.version ?? 0,
      } as const;
    });
  return { scope, targets };
}

function failure(cause: unknown) {
  return cause instanceof ProjectUnavailable || cause instanceof BindingConflict
    ? cause
    : new DefinitionUnavailable();
}

export const privateBindings = Effect.fn("privateBindings")(function* (
  ownerId: string,
  input: typeof BindingSource.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { scope, targets } = await connections(tx, ownerId, input);
        return { environmentId: scope.environmentId, targets };
      }),
    catch: failure,
  });
});

export const changeBinding = Effect.fn("changeBinding")(function* (
  ownerId: string,
  input: typeof BindingChange.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { scope, targets } = await connections(tx, ownerId, input);
        const target = targets.find((item) => item.id === input.targetId);
        if (
          !target ||
          input.environmentId !== scope.environmentId ||
          input.port !== target.port
        ) {
          throw new ProjectUnavailable();
        }

        // A retry after a lost reply may acknowledge only its immediate result.
        if (
          input.version + 1 === target.version &&
          target.enabled === input.enabled
        ) {
          return;
        }
        if (input.version !== target.version) {
          throw new BindingConflict();
        }
        if (target.enabled === input.enabled) {
          return;
        }

        // The project lock serializes changes, including the very first grant.
        const change = {
          enabled: input.enabled,
          version: target.version + 1,
          verifiedAt: null,
        };
        const updated = await tx
          .insert(bindings)
          .values({
            ...scope,
            targetId: target.id,
            port: target.port,
            ...change,
          })
          .onConflictDoUpdate({
            target: [bindings.sourceId, bindings.targetId],
            set: change,
            setWhere: and(
              eq(bindings.ownerId, ownerId),
              eq(bindings.projectId, scope.projectId),
              eq(bindings.environmentId, scope.environmentId),
              eq(bindings.port, target.port),
              eq(bindings.version, target.version),
            ),
          })
          .returning({ version: bindings.version });
        if (!updated.length) {
          throw new BindingConflict();
        }
      }),
    catch: failure,
  });
});
