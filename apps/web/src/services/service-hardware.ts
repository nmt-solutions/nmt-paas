import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, ne, sql } from "@repo/database/drizzle-orm";
import {
  Projects,
  ProjectServices as services,
  NodeOccupancy,
  ResourceStarts as starts,
  UserAccounts,
} from "@repo/database/schema";
import reports from "../config/hardware-evidence.json";
import { effectivePlan, lockAccountPlan } from "./account";
import { hardwareChoices, planAllowsSize } from "./hardware-profiles";
import { planTerms } from "./platform-catalog";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

export const RuntimeEvidence = Context.Reference<unknown>(
  "web/services/RuntimeEvidence",
  {
    defaultValue: () => reports,
  },
);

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

export async function persistentBytes(
  tx: Transaction,
  ownerId: string,
  excludeService?: string,
) {
  // Active choices already include stopped services. Count separate retained
  // volumes as well as quarantined data on retired services and projects.
  const [choices] = await tx
    .select({
      bytes: sql<string>`coalesce(sum((${services.hardware}->>'storageBytes')::bigint),0)`,
    })
    .from(services)
    .innerJoin(Projects, eq(Projects.id, services.projectId))
    .where(
      and(
        eq(Projects.userId, ownerId),
        eq(Projects.resourceStatus, "active"),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        excludeService ? ne(services.id, excludeService) : undefined,
        ne(services.kind, "job"),
      ),
    );
  const [retained] = await tx
    .select({ bytes: sql<string>`coalesce(sum(${NodeOccupancy.dataBytes}),0)` })
    .from(NodeOccupancy)
    .where(eq(NodeOccupancy.ownerId, ownerId));
  // A restarted guest can have several cleanup receipts for the same
  // volume. Count it once, even after the active project choice is gone.
  const volume = sql<string>`coalesce(${starts.execution}->>'retainedVolumeId',
    ${starts.execution}->>'volumeId',${starts.requestId}::text)`;
  const detached = tx
    .selectDistinctOn([volume], {
      bytes: sql<string>`(${starts.allocation}->>'dataBytes')::bigint`.as(
        "dataBytes",
      ),
    })
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, ownerId),
        sql`${starts.execution}->>'postgresDataRemoved' is distinct from 'true'`,
        sql`(${starts.state}='recovery' or (${starts.state}='released'
        and ${starts.execution}->>'retainedVolumeId' is not null))`,
        sql`not exists (select 1 from ${Projects} join ${services}
          on ${services.projectId} = ${Projects.id}
          where ${Projects.id} = ${starts.projectId}
          and ${Projects.userId} = ${ownerId} and ${Projects.resourceStatus} = 'active'
          and ${services.id} = ${starts.serviceId} and ${services.createdBy} = ${ownerId}
          and ${services.retirement} is null)`,
      ),
    )
    .as("detached");
  const [unassigned] = await tx
    .select({
      bytes: sql<string>`coalesce(sum(${detached.bytes}),0)`,
    })
    .from(detached);
  // Each restore adds one physical volume beyond the active service choice.
  // During detach the source holds the second disk. After issue, the target
  // records it even on failure. Retirement already counts each detached disk.
  const pendingDisk = sql`${starts.state}='recovery' and ${starts.execution}->'postgresRestore'->>'state'='fencing'`;
  const extraDisk = sql`${starts.execution}->'postgresOrigin' is not null
    and ${Projects.resourceStatus}='active' and ${services.retirement} is null
    and ${Projects.userId}=${ownerId} and ${services.createdBy}=${ownerId}`;
  const [copies] = await tx
    .select({
      bytes: sql<string>`coalesce(sum((${starts.hardware}->>'storageBytes')::bigint *
        ((case when ${pendingDisk} then 1 else 0 end) +
         (case when ${extraDisk} then 1 else 0 end))),0)`,
    })
    .from(starts)
    .innerJoin(services, eq(services.id, starts.serviceId))
    .innerJoin(Projects, eq(Projects.id, starts.projectId))
    .where(and(eq(starts.ownerId, ownerId), eq(starts.workload, "database")));
  if (!choices || !retained || !unassigned || !copies)
    throw new DefinitionUnavailable();
  return (
    BigInt(choices.bytes) +
    BigInt(copies.bytes) +
    BigInt(retained.bytes) +
    BigInt(unassigned.bytes)
  );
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
          const other = await persistentBytes(tx, ownerId, input.serviceId);
          if (
            other + BigInt(hardware.storageBytes) >
            BigInt(terms.maxPersistentDataBytes)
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
