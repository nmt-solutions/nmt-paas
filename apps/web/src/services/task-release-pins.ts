import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { hook, retryPolicy, taskId } from "@nmt/jobs/contract";
import type { database } from "@repo/database";
import { and, eq, isNull } from "@repo/database/drizzle-orm";
import {
  JobReleases as releases,
  ProjectServices as services,
  ResourceStarts as starts,
  TaskRuns as runs,
  TaskReleasePins as pins,
} from "@repo/database/schema";
import { lockAccountPlan, lockGrant } from "./account";
import { hardwareChoices } from "./hardware-profiles";
import { jobApi } from "./job-api";
import { currentJobRelease, held, releaseBuild } from "./job-releases";
import { jobRegistration } from "./job-settings";
import { catalog } from "./platform-catalog";
import {
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";
import { utcMonth } from "./resource-starts";
import { RuntimeEvidence } from "./service-hardware";
import {
  currentInstallation,
  releasesEnabled,
  selection,
} from "./source-releases";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
const uuid = Schema.String.check(Schema.isUUID());
const target = Schema.Struct({
  ownerId: Schema.NonEmptyString,
  projectId: ProjectId,
  environmentId: uuid,
  serviceId: uuid,
  runId: uuid,
});
const request = Schema.Struct({
  ...target.fields,
  taskId,
  origin: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("console") }),
    Schema.Struct({ kind: Schema.Literal("submission"), consumerId: uuid }),
    Schema.Struct({ kind: Schema.Literal("schedule"), scheduleId: uuid }),
  ]),
});
export type RunTarget = typeof target.Type;
export type PinRequest = typeof request.Type;

export class PinUnavailable extends Schema.TaggedError<PinUnavailable>()(
  "PinUnavailable",
  {
    reason: Schema.Literals([
      "scope",
      "conflict",
      "task",
      "held",
      "size",
      "allowance",
      "storage",
    ]),
    resetsAt: Schema.optionalKey(Schema.String),
  },
) {}

function failure(cause: unknown) {
  if (cause instanceof PinUnavailable) return cause;
  return new PinUnavailable({
    reason: cause instanceof ProjectUnavailable ? "scope" : "storage",
  });
}

export async function lockTaskService(tx: Tx, scope: Omit<RunTarget, "runId">) {
  const project = await lockProject(tx, scope.ownerId, scope.projectId);
  if (project.environmentId !== scope.environmentId)
    throw new ProjectUnavailable();
  const account = await lockAccountPlan(tx, scope.ownerId);
  const [service] = await tx
    .select()
    .from(services)
    .where(
      and(
        eq(services.id, scope.serviceId),
        eq(services.createdBy, scope.ownerId),
        eq(services.projectId, project.id),
        eq(services.kind, "job"),
        isNull(services.retirement),
      ),
    )
    .for("share");
  if (!service) throw new ProjectUnavailable();
  return { service, terms: account.terms };
}

// Run IDs identify an immutable acceptance. Recheck the current service
// before displaying or acting on it, even if its source is no longer active.
export async function lockRunService(tx: Tx, ownerId: string, runId: string) {
  const [target] = await tx
    .select({
      ownerId: runs.ownerId,
      projectId: runs.projectId,
      environmentId: runs.environmentId,
      serviceId: runs.serviceId,
      runId: runs.runId,
    })
    .from(runs)
    .where(and(eq(runs.ownerId, ownerId), eq(runs.runId, runId)));
  if (!target) throw new ProjectUnavailable();
  await lockTaskService(tx, target);
  return target;
}

async function lookup(tx: Tx, scope: RunTarget) {
  const [row] = await tx
    .select({ pin: pins, release: releases, held })
    .from(pins)
    .innerJoin(
      releases,
      and(
        eq(pins.ownerId, releases.ownerId),
        eq(pins.releaseId, releases.releaseId),
      ),
    )
    .innerJoin(starts, releaseBuild)
    .where(
      and(
        eq(pins.ownerId, scope.ownerId),
        eq(pins.runId, scope.runId),
        eq(starts.projectId, scope.projectId),
        eq(starts.environmentId, scope.environmentId),
        eq(starts.serviceId, scope.serviceId),
        eq(starts.workload, "build"),
      ),
    );
  if (!row) return null;
  const { pin, release } = row;
  const { registration, ...code } = release.implementation;
  const { tasks, ...limits } = registration;
  const task = tasks.find((item) => item.id === pin.taskId);
  if (!task) throw new PinUnavailable({ reason: "task" });
  return {
    ...code,
    ...limits,
    releaseId: pin.releaseId,
    version: release.version,
    origin: pin.origin,
    hookHardware: pin.hookHardware,
    task: { ...task, hardware: pin.hardware },
    held: row.held,
  };
}
export type PinnedTask = NonNullable<Awaited<ReturnType<typeof lookup>>>;

// The original registration format stored a literal zero. Never interpret
// a numeric count, on its own, as permission to repeat a side effect.
export function retryLimit(policy: PinnedTask["task"]["retries"]) {
  if (policy === 0)
    return catalog.executionDefaults.defaultAdditionalRetryAttempts;
  if (!Schema.is(retryPolicy)(policy))
    throw new PinUnavailable({ reason: "size" });
  return policy.maxAdditionalAttempts;
}

// Drizzle owns this callback until commit. Resolve dependencies in the
// caller's Effect before entering it, including for nested savepoints.
export async function readPin(tx: Tx, input: RunTarget) {
  const scope = Schema.decodeUnknownOption(target)(input);
  if (scope._tag === "None") throw new PinUnavailable({ reason: "scope" });
  try {
    await lockTaskService(tx, scope.value);
    return await lookup(tx, scope.value);
  } catch (cause) {
    throw failure(cause);
  }
}

export const readTaskRelease = Effect.fn("readTaskRelease")(function* (
  tx: Tx,
  input: RunTarget,
) {
  return yield* Effect.tryPromise({
    try: () => readPin(tx, input),
    catch: failure,
  });
});

export const pinTaskRelease = Effect.fn("pinTaskRelease")(function* (
  tx: Tx,
  input: PinRequest,
) {
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () => pinRelease(tx, input, evidence),
    catch: failure,
  });
});

// The acceptance transaction rolls back on any failure. This operation
// never creates a payload, queue entry or execution on its own.
export async function pinRelease(tx: Tx, input: PinRequest, evidence: unknown) {
  if (!releasesEnabled) throw new PinUnavailable({ reason: "scope" });
  const decoded = Schema.decodeUnknownOption(request)(input, {
    onExcessProperty: "error",
  });
  if (decoded._tag === "None") throw new PinUnavailable({ reason: "scope" });
  const scope = decoded.value;
  try {
    const { ownerId, runId, taskId, origin } = scope;
    const { service, terms } = await lockTaskService(tx, scope);
    const release = await currentJobRelease(tx, scope);
    if (!release) throw new PinUnavailable({ reason: "task" });
    const choices = hardwareChoices(terms, "job", evidence);
    const registration = await jobRegistration(
      tx,
      service,
      scope.environmentId,
      await currentInstallation(tx, ownerId),
      selection(service),
      release,
      choices,
      origin,
    );
    if (!registration || !("scope" in registration))
      throw new ProjectUnavailable();
    if (
      origin.kind === "submission" &&
      !registration.consumers.some(
        (member) => member.id === origin.consumerId && member.enabled,
      )
    )
      throw new ProjectUnavailable();
    // Replays still require the caller's current binding. They do not
    // reconsider the original implementation, size or quota decision.
    const existing = await lookup(tx, scope);
    if (existing) {
      if (existing.settingsScope !== registration.scope)
        throw new ProjectUnavailable();
      if (
        taskId !== existing.task.id ||
        !isDeepStrictEqual(origin, existing.origin)
      )
        throw new PinUnavailable({ reason: "conflict" });
      return existing;
    }
    // Do not fall back to an older image after an incomplete restore.
    if (release.imageFenced) throw new PinUnavailable({ reason: "task" });
    // Read the period only after serializing on the owner. An exhausted
    // grant rejects new work but cannot invalidate an existing receipt.
    const [clock] = await tx
      .select({ month: utcMonth })
      .from(services)
      .where(eq(services.id, service.id));
    if (!clock) throw new ProjectUnavailable();
    const grant = await lockGrant(
      tx,
      ownerId,
      clock.month,
      terms.monthlyCuHours,
    );
    if (grant.remaining === 0) {
      const start = DateTime.makeUnsafe(clock.month);
      throw new PinUnavailable({
        reason: "allowance",
        resetsAt: DateTime.formatIso(DateTime.add(start, { months: 1 })),
      });
    }
    if (release.held) throw new PinUnavailable({ reason: "held" });
    // Select the service version first. A removed task must never fall
    // back to an older implementation with the same name.
    const task = registration.tasks.find((item) => item.id === taskId);
    if (!task) throw new PinUnavailable({ reason: "task" });
    const policies = [task.onFailure, task.onCancel];
    const hookHardware = policies.some((policy) => policy !== undefined)
      ? (service.hookHardware ?? task.hardware)
      : null;
    if (hookHardware) {
      const sizes = hardwareChoices(terms, "job", evidence, true);
      if (
        !sizes.some((size) => isDeepStrictEqual(size, hookHardware)) ||
        policies.some(
          (policy) =>
            policy !== undefined &&
            (!Schema.is(hook)(policy) ||
              (policy.retry?.maxAdditionalAttempts ?? 0) >=
                terms.maxHookAttempts),
        )
      )
        throw new PinUnavailable({ reason: "size" });
    }
    if (
      !choices.some((item) => isDeepStrictEqual(item, task.hardware)) ||
      task.timeoutSeconds > terms.maxTaskAttemptSeconds ||
      retryLimit(task.retries) > terms.maxAdditionalRetryAttempts ||
      registration.tasks.length > terms.maxTaskDefinitionsPerJobService ||
      registration.maxPayloadBytes > terms.maxPayloadBytes ||
      registration.maxResultBytes > terms.maxResultBytes ||
      registration.maxCheckpointBytes > terms.maxCheckpointBytes
    )
      throw new PinUnavailable({ reason: "size" });
    const api = await jobApi(tx, service, scope.environmentId);
    const [saved] = await tx
      .insert(pins)
      .values({
        ownerId,
        runId,
        releaseId: release.releaseId,
        taskId,
        origin,
        apiAtAcceptance: api?.linked
          ? {
              linked: true,
              backendId: api.target.backendId,
              name: api.name,
              releaseId: api.target.releaseId,
              commit: api.commit,
            }
          : { linked: false },
        hardware: task.hardware,
        hookHardware,
      })
      .onConflictDoNothing()
      .returning({ id: pins.runId });
    if (!saved) throw new PinUnavailable({ reason: "conflict" });
    const pinned = await lookup(tx, scope);
    if (!pinned) throw new PinUnavailable({ reason: "storage" });
    return pinned;
  } catch (cause) {
    throw failure(cause);
  }
}
