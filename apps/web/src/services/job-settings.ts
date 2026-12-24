import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { taskId } from "@nmt/jobs/contract";
import * as Schema from "effect/Schema";
import type { database } from "@repo/database";
import { and, eq, inArray, isNull, ne } from "@repo/database/drizzle-orm";
import {
  ProjectServices as services,
  type SourceRelease,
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

// Settings belong to a single production source. A new commit on that
// branch can keep its consumers only after its own successful discovery.
export async function jobRegistration(
  tx: Tx,
  service: Service,
  environmentId: string,
  installationId: number | null,
  selection: string,
  release: SourceRelease | null | undefined,
  choices: ServiceHardware[],
) {
  const source = service.source;
  const proof = release?.provenance;
  if (service.kind !== "job" || !release || !proof?.registration) return;
  const { repository, branch, registration } = proof;
  const summary = {
    ...registration,
    repository,
    branch,
    commit: release.commit,
  };
  if (
    !source ||
    release.sourceDigest !== selection ||
    release.installationId !== installationId ||
    release.commit !== source.commit ||
    release.repoId !== source.repoId ||
    repository !== source.repository ||
    branch !== source.resolvedBranch ||
    registration.rootDirectory !== source.rootDirectory
  ) {
    return { ...summary, target: null, consumers: [], choices: [] };
  }

  const scope = createHash("sha256")
    .update(
      JSON.stringify([
        service.createdBy,
        service.projectId,
        environmentId,
        service.id,
        installationId,
        source.repoId,
        repository,
        branch,
        source.branch,
        source.rootDirectory,
      ]),
    )
    .digest("hex");
  const saved =
    service.jobSettings?.scope === scope ? service.jobSettings : null;
  const target = {
    projectId: service.projectId,
    serviceId: service.id,
    environmentId,
    registrationId: release.id,
    revision: saved?.revision ?? null,
  };

  // Only active server workloads can be consumers. Never infer callers
  // from private networking, shared source code or build credentials.
  const members = await tx
    .select({ id: services.id, name: services.name, kind: services.kind })
    .from(services)
    .where(
      and(
        eq(services.createdBy, service.createdBy),
        eq(services.projectId, service.projectId),
        ne(services.id, service.id),
        isNull(services.retirement),
        inArray(services.kind, ["backend", "job"]),
      ),
    )
    .orderBy(services.name, services.id)
    .for("share");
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
  return { ...summary, tasks, target, consumers, scope, choices };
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
    if (input.enabled) enabled.add(input.consumerId);
    else enabled.delete(input.consumerId);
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
