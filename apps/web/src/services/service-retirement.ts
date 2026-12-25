import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, exists, inArray, or, sql } from "@repo/database/drizzle-orm";
import {
  DomainNames as names,
  ProjectServices as services,
  ResourceStarts as starts,
  ServiceBindings as bindings,
  ServiceDomains as domains,
  ServiceSecrets as secrets,
  type ServiceRetirementTask,
} from "@repo/database/schema";
import { lockAccountPlan } from "./account";
import { stopRetiredExecution } from "./bounded-executions";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";
import { SecretCustody } from "./secret-custody";

const uuid = Schema.String.check(Schema.isUUID());
export const ServiceRetirement = Schema.Struct({
  projectId: ProjectId,
  environmentId: uuid,
  serviceId: uuid,
});

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Target = typeof ServiceRetirement.Type;

export async function lockServiceForRetirement(
  tx: Tx,
  ownerId: string,
  input: Target,
) {
  const { projectId, serviceId, environmentId } = input;
  const project = await lockProject(tx, ownerId, projectId, "retirement");
  if (project.environmentId !== environmentId) throw new ProjectUnavailable();
  await lockAccountPlan(tx, ownerId);
  const key = and(
    eq(services.id, serviceId),
    eq(services.projectId, projectId),
    eq(services.createdBy, ownerId),
  );
  const [service] = await tx.select().from(services).where(key).for("update");
  if (
    !service ||
    // Retained database storage still counts after the project disappears.
    // No other service gains access through an inactive project.
    (project.resourceStatus !== "active" && service.kind !== "database") ||
    (service.retirement && service.retirement.environmentId !== environmentId)
  ) {
    throw new ProjectUnavailable();
  }
  return { key, kind: service.kind, retirement: service.retirement };
}

const revokeSecrets = Effect.fn("revokeRetiredServiceSecrets")(function* (
  ownerId: string,
  input: Target,
) {
  const custody = yield* SecretCustody;
  const { projectId, serviceId, environmentId } = input;
  yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { key, retirement } = await lockServiceForRetirement(
          tx,
          ownerId,
          input,
        );
        const task = retirement?.pending.find((item) => "secrets" in item);
        if (!retirement || !task) return;

        // The independent authority also survives a restore of the application
        // database. An already revoked copy is safe to confirm again.
        await custody.retireCopies(
          { id: serviceId, projectId, ownerId },
          environmentId,
          task.secrets.map((item) => ({ ...item, serviceId })),
          serviceId,
        );
        const pending = retirement.pending.filter(
          (item) => !("secrets" in item),
        );
        await tx
          .update(services)
          .set({ retirement: { environmentId, pending } })
          .where(key);
      }),
    catch: () => new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
});

async function revokeRoutes(tx: Tx, ownerId: string, target: Target) {
  const { projectId, environmentId, serviceId } = target;
  await tx
    .update(bindings)
    .set({
      enabled: false,
      verifiedAt: null,
      version: sql`${bindings.version} + 1`,
    })
    .where(
      and(
        eq(bindings.ownerId, ownerId),
        eq(bindings.projectId, projectId),
        eq(bindings.environmentId, environmentId),
        or(eq(bindings.sourceId, serviceId), eq(bindings.targetId, serviceId)),
        eq(bindings.enabled, true),
      ),
    );

  // Withdraw only the assignment for this claim. Keep the request for audit.
  await tx.delete(names).where(
    exists(
      tx
        .select({ id: domains.id })
        .from(domains)
        .where(
          and(
            eq(domains.id, names.serviceDomainId),
            eq(domains.domain, names.domain),
            eq(domains.ownerId, ownerId),
            eq(domains.projectId, projectId),
            eq(domains.environmentId, environmentId),
            eq(domains.serviceId, serviceId),
          ),
        ),
    ),
  );
}

// Commit the loss of authority and the complete work list together. A retry
// never discovers a new target by service name, image tag or hostname.
async function beginRetirement(tx: Tx, ownerId: string, input: Target) {
  const { projectId, serviceId, environmentId } = input;
  const { key, retirement } = await lockServiceForRetirement(
    tx,
    ownerId,
    input,
  );
  if (retirement) return retirement.pending;

  const scope = and(
    eq(starts.serviceId, serviceId),
    eq(starts.ownerId, ownerId),
    eq(starts.projectId, projectId),
    eq(starts.environmentId, environmentId),
  );
  const held = await tx
    .select()
    .from(starts)
    .where(and(scope, eq(starts.state, "recovery")))
    .for("update");
  const pending: ServiceRetirementTask[] = held.map((item) => ({
    requestId: item.requestId,
    workload: item.workload,
    releaseId: item.release?.id ?? null,
    identity: item.execution?.issuedIdentity ?? null,
  }));
  const credentials = await tx
    .select({ id: secrets.id, version: secrets.version })
    .from(secrets)
    .where(
      and(
        eq(secrets.ownerId, ownerId),
        eq(secrets.projectId, projectId),
        eq(secrets.environmentId, environmentId),
        eq(secrets.serviceId, serviceId),
      ),
    );
  // A restored application can predate a secret that is still in custody.
  // Even an empty inventory needs independent confirmation.
  pending.unshift({ secrets: credentials });

  // Make the incident visible even if the process exits before sending
  // a stop. Keep any in-flight stop eligible for its original receipt.
  for (const item of held) {
    const run = item.execution;
    if (!run || run.stopRequested) continue;
    await tx
      .update(starts)
      .set({
        execution: {
          ...run,
          state: "unknown",
          stopRequested: true,
          pending: false,
        },
      })
      .where(and(scope, eq(starts.requestId, item.requestId)));
  }

  await tx
    .update(starts)
    .set({ state: "released", reason: null })
    .where(
      and(scope, inArray(starts.state, ["queued", "waiting", "reserved"])),
    );
  await revokeRoutes(tx, ownerId, input);
  await tx
    .update(services)
    .set({ retirement: { environmentId, pending } })
    .where(key);
  return pending;
}

export const retireService = Effect.fn("retireService")(function* (
  ownerId: string,
  input: Target,
) {
  const targets = yield* Effect.tryPromise({
    try: () =>
      database.transaction((tx) => beginRetirement(tx, ownerId, input)),
    catch: (error) =>
      error instanceof ProjectUnavailable ? error : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
  if (!targets.length) return { pending: 0 };

  // No transaction spans a node call. An unavailable target must not stop
  // cleanup of another build or guest, including the other production slot.
  for (const target of targets) {
    if ("secrets" in target) {
      yield* revokeSecrets(ownerId, input).pipe(
        Effect.provide(SecretCustody.layer),
        Effect.ignore,
      );
    } else {
      yield* stopRetiredExecution(ownerId, input, target).pipe(Effect.ignore);
    }
  }
  const saved = yield* Effect.tryPromise({
    try: () =>
      database.transaction((tx) =>
        lockServiceForRetirement(tx, ownerId, input),
      ),
    catch: (error) =>
      error instanceof ProjectUnavailable ? error : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
  if (!saved.retirement) return yield* new ProjectUnavailable();
  return { pending: saved.retirement.pending.length };
});
