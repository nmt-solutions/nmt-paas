import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { taskId } from "@nmt/jobs/contract";
import * as Schema from "effect/Schema";
import type { database } from "@repo/database";
import { and, eq, inArray, isNull, ne, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices as services,
  TaskTriggerCredentials as credentials,
  type JobReleases,
  type TaskOrigin,
  type ServiceSource,
  type ServiceHardware,
} from "@repo/database/schema";
import { ProjectId, ProjectUnavailable } from "./project-definitions";
import { SizeUnavailable } from "./service-hardware";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Service = typeof services.$inferSelect;
const uuid = Schema.String.check(Schema.isUUID());

const targetFields = {
  projectId: ProjectId,
  serviceId: uuid,
  environmentId: uuid,
  registrationId: uuid,
  revision: Schema.NullOr(uuid),
};
export const IssueTaskKey = Schema.Struct({
  ...targetFields,
  consumerId: uuid,
});
export const TaskSettingsChange = Schema.Union([
  Schema.Struct({ ...targetFields, consumerId: uuid, enabled: Schema.Boolean }),
  Schema.Struct({
    ...targetFields,
    taskId,
    catalogVersion: Schema.NonEmptyString,
    profileId: Schema.NonEmptyString,
    storageBytes: Schema.Int,
  }),
]);

// Commit and build changes do not move consumer access to another source.
export function jobSettingsScope(
  service: Service,
  environmentId: string,
  installationId: number,
  source: ServiceSource,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        service.createdBy,
        service.projectId,
        environmentId,
        service.id,
        installationId,
        source.repoId,
        source.repository,
        source.resolvedBranch,
        source.branch,
        source.rootDirectory,
      ]),
    )
    .digest("hex");
}

export async function jobRegistration(
  tx: Tx,
  service: Service,
  environmentId: string,
  installationId: number | null,
  selection: string,
  release: typeof JobReleases.$inferSelect | undefined,
  choices: ServiceHardware[],
  origin?: TaskOrigin,
) {
  const source = service.source;
  if (service.kind !== "job" || !release) return;
  const {
    repository,
    branch,
    registration,
    commit,
    settingsScope: scope,
  } = release.implementation;
  const summary = {
    ...registration,
    repository,
    branch,
    commit,
    version: release.version,
    releaseId: release.releaseId,
    archive: release.implementation.archive,
    image: release.implementation.image,
  };
  if (
    !source ||
    !installationId ||
    jobSettingsScope(service, environmentId, installationId, source) !== scope
  ) {
    return { ...summary, target: null, consumers: [], choices: [] };
  }

  const saved =
    service.jobSettings?.scope === scope ? service.jobSettings : null;
  // A failed push leaves this version callable. Its owner must still be
  // able to revoke access while the next commit is waiting for a good build.
  const revokeOnly = release.implementation.sourceDigest !== selection;
  const target = {
    projectId: service.projectId,
    serviceId: service.id,
    environmentId,
    registrationId: release.releaseId,
    revision: saved?.revision ?? null,
  };

  // Only active server workloads can be consumers. Never infer callers
  // from private networking, shared source code or build credentials.
  const members = await activeConsumers(tx, service, scope, origin);
  const enabled = new Set(saved?.consumers);
  const consumers = members.map((member) => ({
    ...member,
    enabled: enabled.has(member.id),
  }));
  const overrides = new Map(
    saved?.overrides.map((item) => [item.taskId, item.hardware]),
  );
  const tasks = registration.tasks.map((task) => ({
    ...task,
    hardware: overrides.get(task.id) ?? task.hardware,
  }));
  return { ...summary, tasks, target, revokeOnly, consumers, scope, choices };
}

// Only the console needs a project-wide list. A submission locks just its
// caller and a schedule occurrence has no calling workload.
async function activeConsumers(
  tx: Tx,
  service: Service,
  scope: string,
  origin?: TaskOrigin,
) {
  if (origin && origin.kind !== "submission") return [];
  return tx
    .select({
      id: services.id,
      name: services.name,
      kind: services.kind,
      keyExpiresAt: credentials.expiresAt,
    })
    .from(services)
    .leftJoin(
      credentials,
      and(
        eq(credentials.consumerId, services.id),
        eq(credentials.serviceId, service.id),
        eq(credentials.ownerId, service.createdBy),
        eq(credentials.scope, scope),
        sql`${credentials.expiresAt} > clock_timestamp()`,
      ),
    )
    .where(
      and(
        eq(services.createdBy, service.createdBy),
        eq(services.projectId, service.projectId),
        ne(services.id, service.id),
        isNull(services.retirement),
        inArray(services.kind, ["backend", "job"]),
        origin ? eq(services.id, origin.consumerId) : undefined,
      ),
    )
    .orderBy(services.name, services.id)
    .for("share", { of: services });
}

export async function updateTaskSettings(
  tx: Tx,
  service: Service,
  registration: NonNullable<Awaited<ReturnType<typeof jobRegistration>>>,
  input: typeof TaskSettingsChange.Type,
) {
  if (!registration.target) throw new ProjectUnavailable();
  const enabled = new Set(
    registration.consumers
      .filter((member) => member.enabled)
      .map((member) => member.id),
  );
  const saved =
    service.jobSettings?.scope === registration.scope
      ? service.jobSettings
      : null;
  const overrides = new Map(
    saved?.overrides.map((item) => [item.taskId, item.hardware]),
  );
  const current = new Set(registration.tasks.map((task) => task.id));
  if ("consumerId" in input) {
    if (
      !registration.consumers.some((member) => member.id === input.consumerId)
    )
      throw new ProjectUnavailable();
    if (input.enabled) {
      enabled.add(input.consumerId);
    } else {
      enabled.delete(input.consumerId);
      // A later re-grant must never reactivate an old credential.
      await tx
        .delete(credentials)
        .where(
          and(
            eq(credentials.ownerId, service.createdBy),
            eq(credentials.serviceId, service.id),
            eq(credentials.consumerId, input.consumerId),
          ),
        );
    }
  } else {
    if (!current.has(input.taskId)) throw new ProjectUnavailable();
    const hardware = registration.choices.find(
      (choice) =>
        choice.catalogVersion === input.catalogVersion &&
        choice.profileId === input.profileId &&
        choice.storageBytes === input.storageBytes,
    );
    if (!hardware) throw new SizeUnavailable();
    overrides.set(input.taskId, hardware);
  }
  await tx
    .update(services)
    .set({
      jobSettings: {
        scope: registration.scope,
        consumers: [...enabled],
        revision: randomUUID(),
        overrides: [...overrides]
          .filter(([id]) => current.has(id))
          .map(([taskId, hardware]) => ({ taskId, hardware })),
      },
    })
    .where(
      and(
        eq(services.id, input.serviceId),
        eq(services.projectId, input.projectId),
        eq(services.createdBy, service.createdBy),
        isNull(services.retirement),
      ),
    );
}
