import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  Projects,
  ProjectServices as services,
  ResourceStarts as starts,
  UserAccounts,
} from "@repo/database/schema";
import { persistentBytes } from "./account-capacity";
import { effectivePlan, lockAccountPlan } from "./account";
import {
  hardwareChoices,
  planAllowsSize,
  RuntimeEvidence,
} from "./hardware-profiles";
import { planTerms } from "./platform-catalog";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

export { RuntimeEvidence };

export const HardwareTarget = Schema.Struct({
  projectId: ProjectId,
  serviceId: Schema.String.check(Schema.isUUID()),
  hook: Schema.optional(Schema.Boolean),
});

export const HardwareSelection = Schema.Struct({
  ...HardwareTarget.fields,
  catalogVersion: Schema.NonEmptyString,
  profileId: Schema.NonEmptyString,
  storageBytes: Schema.Int.check(Schema.isGreaterThan(0)),
});

export class SizeUnavailable extends Schema.TaggedError<SizeUnavailable>()(
  "SizeUnavailable",
  {},
) {}

export class StorageLimit extends Schema.TaggedError<StorageLimit>()(
  "StorageLimit",
  { limitBytes: Schema.Int },
) {}

export class StartInProgress extends Schema.TaggedError<StartInProgress>()(
  "StartInProgress",
  {},
) {}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

// While a resize waits for capacity, the service still records the last
// working size. Retry and dispatch must check the pending selection instead.
// Dispatch also verifies the owner's operation before issuing a grant.
export function selectedHardware(
  service: typeof services.$inferSelect,
  request: typeof starts.$inferSelect | undefined,
  hook?: boolean,
) {
  if (request?.release?.resume?.resize) return request.hardware;
  return hook ? service.hookHardware : service.hardware;
}

// Call after locking the service. A lost response or stale dialog must never
// replace a live reservation or change its selected size.
export async function requireIdle(
  tx: Transaction,
  serviceId: string,
  workload: typeof starts.$inferSelect.workload,
) {
  const [active] = await tx
    .select({ id: starts.requestId })
    .from(starts)
    .where(
      and(
        eq(starts.serviceId, serviceId),
        eq(starts.workload, workload),
        sql`(${starts.state} in ('queued','reserved','recovery') or
        (${starts.state} = 'waiting' and ${starts.deadline} > clock_timestamp()))`,
      ),
    )
    .limit(1);
  if (active) throw new StartInProgress();
}

export function workload(
  kind: typeof services.$inferSelect.kind,
  hook?: boolean,
) {
  if (kind !== "job") return kind;
  return hook ? "customer-hook-attempt" : "task-attempt";
}

function ownedService(ownerId: string, input: typeof HardwareTarget.Type) {
  return and(
    eq(services.projectId, input.projectId),
    eq(services.id, input.serviceId),
    eq(services.createdBy, ownerId),
    isNull(services.retirement),
    input.hook ? eq(services.kind, "job") : undefined,
  );
}

// A saved CPU and memory change cannot provision a different disk. The
// last serving guest owns the retained volume, even after a failed resize.
function retainedServiceBytes(
  ownerId: string,
  input: typeof HardwareTarget.Type,
  environmentId: string | typeof Projects.productionEnvironmentId,
) {
  return sql<number | null>`(
    select (app.hardware->>'storageBytes')::bigint
    from ${starts} app
    where app."ownerId" = ${ownerId} and app."projectId" = ${input.projectId}
      and app."environmentId" = ${environmentId}
      and app."serviceId" = ${input.serviceId}
      and app.state = 'released'
      and (app.workload = 'database' or (app.workload in ('frontend','backend')
        and app.execution->>'production' = 'serving'))
      and app.execution->>'retainedVolumeId' is not null
    order by (app.execution->>'generation')::bigint desc
    limit 1
  )`.mapWith(Number);
}

export const serviceHardware = Effect.fn("serviceHardware")(function* (
  ownerId: string,
  input: typeof HardwareTarget.Type,
) {
  const [service] = yield* Effect.tryPromise({
    try: () =>
      database
        .select({
          kind: services.kind,
          selection: input.hook ? services.hookHardware : services.hardware,
          retainedBytes: retainedServiceBytes(
            ownerId,
            input,
            Projects.productionEnvironmentId,
          ),
          plan: effectivePlan,
        })
        .from(services)
        .innerJoin(Projects, eq(Projects.id, services.projectId))
        .innerJoin(UserAccounts, eq(UserAccounts.ownerId, Projects.userId))
        .where(
          and(
            ownedService(ownerId, input),
            eq(Projects.userId, ownerId),
            eq(Projects.resourceStatus, "active"),
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  if (!service) {
    return yield* new ProjectUnavailable();
  }

  const terms = planTerms(service.plan);
  const evidence = yield* RuntimeEvidence;
  return {
    selection: service.selection,
    pausedOn:
      service.retainedBytes !== null &&
      service.selection &&
      !planAllowsSize(terms, service.kind, service.selection)
        ? service.plan
        : null,
    choices: hardwareChoices(terms, service.kind, evidence, input.hook).filter(
      (item) =>
        service.retainedBytes === null ||
        item.storageBytes === service.retainedBytes,
    ),
  };
});

export const saveHardware = Effect.fn("saveHardware")(function* (
  ownerId: string,
  input: typeof HardwareSelection.Type,
) {
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project = await lockProject(tx, ownerId, input.projectId);
        const { terms } = await lockAccountPlan(tx, ownerId);
        const scope = ownedService(ownerId, input);
        const [service] = await tx
          .select({
            kind: services.kind,
            retainedBytes: retainedServiceBytes(
              ownerId,
              input,
              project.environmentId,
            ),
          })
          .from(services)
          .where(scope)
          .for("update");
        if (!service) {
          throw new ProjectUnavailable();
        }
        await requireIdle(
          tx,
          input.serviceId,
          workload(service.kind, input.hook),
        );

        const choices = hardwareChoices(
          terms,
          service.kind,
          evidence,
          input.hook,
        );
        const hardware = choices.find(
          (choice) =>
            choice.catalogVersion === input.catalogVersion &&
            choice.profileId === input.profileId &&
            choice.storageBytes === input.storageBytes,
        );
        if (
          !hardware ||
          (service.retainedBytes !== null &&
            hardware.storageBytes !== service.retainedBytes)
        ) {
          throw new SizeUnavailable();
        }

        // Count choices on the owner's active projects, including stopped
        // services. Retired definitions have no allocation of their own.
        // Retained physical volumes must be accounted for until reclaimed.
        if (service.kind !== "job") {
          const proposed = await persistentBytes(tx, ownerId, {
            serviceId: input.serviceId,
            storageBytes: hardware.storageBytes,
          });
          if (
            proposed > BigInt(terms.maxPersistentDataBytes) &&
            proposed > (await persistentBytes(tx, ownerId))
          ) {
            throw new StorageLimit({
              limitBytes: terms.maxPersistentDataBytes,
            });
          }
        }

        const change = input.hook ? { hookHardware: hardware } : { hardware };
        await tx.update(services).set(change).where(scope);
        return hardware;
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ||
      cause instanceof StartInProgress ||
      cause instanceof SizeUnavailable ||
      cause instanceof StorageLimit
        ? cause
        : new DefinitionUnavailable(),
  });
});
