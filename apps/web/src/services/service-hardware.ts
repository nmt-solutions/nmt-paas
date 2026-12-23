import "server-only";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, ne, sql } from "@repo/database/drizzle-orm";
import {
  Projects,
  ProjectServices as services,
  UserAccounts,
} from "@repo/database/schema";
import reports from "../config/hardware-evidence.json";
import { lockAccountPlan } from "./account";
import { hardwareChoices } from "./hardware-profiles";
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

function ownedService(ownerId: string, input: typeof HardwareTarget.Type) {
  return and(
    eq(services.projectId, input.projectId),
    eq(services.id, input.serviceId),
    eq(services.createdBy, ownerId),
    input.hook ? eq(services.kind, "job") : undefined,
  );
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
          plan: UserAccounts.plan,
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
    choices: hardwareChoices(terms, service.kind, evidence, input.hook),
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
        await lockProject(tx, ownerId, input.projectId);
        const { terms } = await lockAccountPlan(tx, ownerId);
        const scope = ownedService(ownerId, input);
        const [service] = await tx
          .select({ kind: services.kind })
          .from(services)
          .where(scope)
          .for("update");
        if (!service) {
          throw new ProjectUnavailable();
        }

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
        if (!hardware) {
          throw new SizeUnavailable();
        }

        // Count choices on the owner's active projects, including stopped
        // services. Retired definitions have no allocation of their own.
        // Retained physical volumes must be accounted for until reclaimed.
        if (service.kind !== "job") {
          const [other] = await tx
            .select({
              bytes: sql<string>`coalesce(sum((${services.hardware}->>'storageBytes')::bigint), 0)`,
            })
            .from(services)
            .innerJoin(Projects, eq(Projects.id, services.projectId))
            .where(
              and(
                eq(Projects.userId, ownerId),
                eq(Projects.resourceStatus, "active"),
                eq(services.createdBy, ownerId),
                ne(services.id, input.serviceId),
                ne(services.kind, "job"),
              ),
            );
          if (
            !other ||
            BigInt(other.bytes) + BigInt(hardware.storageBytes) >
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
      cause instanceof SizeUnavailable ||
      cause instanceof StorageLimit
        ? cause
        : new DefinitionUnavailable(),
  });
});
