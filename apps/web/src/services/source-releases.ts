import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { prepareBuildContext } from "@repo/api-sdk/node-execution";
import { database, type Transaction as Tx } from "@repo/database";
import {
  and,
  desc,
  eq,
  isNull,
  isNotNull,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  GithubAppInstallations as installations,
  JobReleases,
  ProjectServices as services,
  Projects,
  ResourceStarts as starts,
  ServiceBindings as bindings,
  UserAccounts,
  ServiceOperations as operations,
  type ServiceHardware,
  type SourceRelease,
} from "@repo/database/schema";
import { releasesEnabled } from "./release-policy";
import { ports } from "../config/domains.json";
import settings from "../config/releases.json";
import { effectivePlan, lockAccountPlan } from "./account";
import { releasePayload } from "./execution-identity";
import { bindJobApi, jobApi } from "./job-api";
import {
  currentJobRelease,
  publishJobRelease,
  recentTaskRuns,
  serviceSchedules,
  releaseBuild,
} from "./job-releases";
import {
  jobRegistration,
  updateTaskSettings,
  type TaskSettingsChange,
} from "./job-settings";
import { hardwareChoices, platformHardware } from "./hardware-profiles";
import { catalog, minimumScheduleMinutes, planTerms } from "./platform-catalog";
import { readSource, SourceUnavailable } from "./production-source";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";
import {
  checkStatus,
  computeExhaustedFor,
  expiredWait,
  reserve,
} from "./resource-starts";
import { buildSecretsChanged, serviceState } from "./service-lifecycle";
import { PostgresAdmission } from "./postgres-admission";
import { SecretError } from "./secret-custody";
import { buildInputs } from "./scoped-secrets";
import {
  requireIdle,
  RuntimeEvidence,
  SizeUnavailable,
  StartInProgress,
} from "./service-hardware";

const uuid = Schema.String.check(Schema.isUUID());
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export const ReleaseTarget = Schema.Struct({
  projectId: ProjectId,
  serviceId: uuid,
  requestId: uuid,
});
export const ReleaseRequest = Schema.Struct({
  ...ReleaseTarget.fields,
  buildOnly: Schema.optionalKey(Schema.Boolean),
  selection: digest,
  review: Schema.optionalKey(digest),
  decision: Schema.optionalKey(
    Schema.Literals(["apply", "acknowledge", "force"]),
  ),
});

export class ReviewChanged extends Schema.TaggedError<ReviewChanged>()(
  "ReviewChanged",
  {},
) {}
type Target = typeof ReleaseTarget.Type;
type Start = typeof starts.$inferSelect;
type Service = typeof services.$inferSelect;
export { releasesEnabled };

function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function selection(service: Service) {
  return fingerprint([service.source, service.hardware]);
}

function selectedAppPort(service: Service) {
  if (service.kind === "frontend" || service.kind === "backend") {
    return service.source?.port ?? ports[service.kind];
  }
}

function owned(
  ownerId: string,
  target: Pick<Target, "projectId" | "serviceId">,
) {
  return and(
    eq(services.projectId, target.projectId),
    eq(services.id, target.serviceId),
    eq(services.createdBy, ownerId),
    isNull(services.retirement),
    sql`${services.kind} in ('frontend','backend','job')`,
  );
}

export async function currentInstallation(tx: Tx, ownerId: string) {
  const [current] = await tx
    .select({
      installationId: installations.installationId,
      state: installations.state,
    })
    .from(installations)
    .where(
      and(
        eq(installations.userId, ownerId),
        eq(installations.resourceStatus, "active"),
      ),
    )
    .orderBy(desc(installations.id))
    .limit(1)
    .for("share");
  return current?.state === "completed" ? current.installationId : null;
}

export function runtimeChoice(
  service: Service,
  plan: string,
  evidence: unknown,
) {
  const choices = hardwareChoices(planTerms(plan), service.kind, evidence);
  if (service.kind === "job" && !service.hardware) {
    return choices.find(
      (choice) =>
        choice.profileId === "free-256" && choice.storageBytes === 256_000_000,
    );
  }
  return choices.find((item) => isDeepStrictEqual(item, service.hardware));
}

export async function releaseAccess(
  tx: Tx,
  scope: Pick<Start, "ownerId" | "projectId" | "environmentId" | "serviceId">,
) {
  const inputs = await buildInputs(tx, scope);
  const installationId = await currentInstallation(tx, scope.ownerId);
  return { inputs, installationId };
}

export async function reserveRelease(
  tx: Tx,
  scope: Pick<
    Start,
    "ownerId" | "projectId" | "serviceId" | "environmentId" | "plan"
  >,
  workload: Start["workload"],
  hardware: ServiceHardware,
  release: SourceRelease,
  evidence: unknown,
  queued = false,
) {
  const [request] = await tx
    .insert(starts)
    .values({
      ownerId: scope.ownerId,
      projectId: scope.projectId,
      serviceId: scope.serviceId,
      environmentId: scope.environmentId,
      plan: scope.plan,
      requestId: workload === "build" ? release.id : randomUUID(),
      workload,
      hardware,
      release,
      state: queued ? "queued" : "waiting",
      reason: queued ? null : "host",
      deadline: sql`clock_timestamp()+${catalog.executionDefaults.pendingCapacityDeadlineSeconds} * interval '1 second'`,
    })
    .returning();
  if (!request) throw new DefinitionUnavailable();
  return queued ? request : reserve(tx, request, evidence);
}

// Include the current hold and dependency versions in the review without
// exposing another job's data. Applying a release cannot lift a hold.
async function compatibilityHolds(
  tx: Tx,
  ownerId: string,
  environmentId: string,
  service: Service,
) {
  if (service.kind !== "job" && service.kind !== "backend") return [];
  const hold = sql<
    SourceRelease["compatibilityHold"]
  >`${starts.release}->'compatibilityHold'`;
  return tx
    .select({ releaseId: starts.requestId, hold })
    .from(starts)
    .innerJoin(services, eq(services.id, starts.serviceId))
    .where(
      and(
        eq(starts.ownerId, ownerId),
        eq(starts.projectId, service.projectId),
        eq(starts.environmentId, environmentId),
        eq(starts.workload, "build"),
        eq(starts.state, "released"),
        eq(services.kind, "job"),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
        eq(services.projectId, service.projectId),
        sql`${hold} is not null`,
        service.kind === "job"
          ? eq(starts.serviceId, service.id)
          : sql`${hold}->'dependencies'->>${service.id}::text is not null`,
      ),
    )
    .orderBy(starts.requestId);
}

const activeFirst = desc(
  sql`${starts.state} in ('waiting','reserved','recovery')`,
);
const pendingCommand = sql<boolean>`(${starts.execution}->>'pending')::boolean
  and extract(epoch from clock_timestamp())*1000 < (${starts.execution}->>'operationAt')::bigint
  + ${catalog.executionDefaults.hardKillConfirmationTimeoutSeconds * 1000}::bigint
  + case when ${starts.execution}->>'serviceStop'='true'
    then ${catalog.executionDefaults.serviceStopGraceSeconds * 1000}::bigint else 0 end`;

function releaseRows(
  tx: Tx,
  scope: ReturnType<typeof and>,
  workload: Start["workload"],
) {
  return tx
    .select({
      item: starts,
      ...checkStatus,
      ageDays:
        sql<number>`extract(epoch from (clock_timestamp()-coalesce(to_timestamp((${starts.execution}->>'confirmedAt')::double precision/1000),${starts.createdAt})))/86400`.mapWith(
          Number,
        ),
      pending: pendingCommand,
    })
    .from(starts)
    .where(and(scope, eq(starts.workload, workload)));
}

async function latestRelease(
  tx: Tx,
  scope: ReturnType<typeof and>,
  workload: Start["workload"],
) {
  const [row] = await releaseRows(tx, scope, workload)
    .orderBy(activeFirst, desc(starts.createdAt))
    .limit(1);
  return row;
}

// The unique serving index makes this selection independent of build order.
// A second guest can be ready without being authorized to receive traffic.
export async function productionApps(
  tx: Tx,
  service: Service,
  environmentId: string,
) {
  if (service.kind !== "frontend" && service.kind !== "backend") return [];
  return releaseRows(
    tx,
    and(
      eq(starts.ownerId, service.createdBy),
      eq(starts.projectId, service.projectId),
      eq(starts.serviceId, service.id),
      eq(starts.environmentId, environmentId),
      sql`${starts.state} in ('waiting','reserved','recovery')`,
    ),
    service.kind,
  ).orderBy(desc(starts.createdAt));
}

type Observation = {
  item: Pick<Start, "state" | "reason" | "execution">;
  expiredCheck: boolean;
  unavailable: boolean;
  pending: boolean;
};

export function healthy(row: Observation | undefined) {
  const run = row?.item.execution;
  return (
    !!row &&
    !row.unavailable &&
    !row.expiredCheck &&
    run?.state === "running" &&
    run.stage === "ready" &&
    !run.stopRequested
  );
}

function isServing(row: Observation) {
  const role = row.item.execution?.production;
  return healthy(row) && (role === "serving" || role === "verifying");
}

export function servingApp(apps: Awaited<ReturnType<typeof productionApps>>) {
  return apps.find(isServing);
}

// A saved private connection identifies a particular service, not whichever
// service later takes its slot. The project lock serializes binding changes,
// retirement and the first ready observation with this admission decision.
export async function readyDependencies(
  tx: Tx,
  scope: Pick<Start, "ownerId" | "projectId" | "environmentId" | "serviceId">,
  approval = Effect.runSync(PostgresAdmission),
) {
  const { ownerId, projectId, environmentId, serviceId } = scope;
  const rows = await tx
    .select({
      api: services.jobApi,
      id: bindings.targetId,
      port: bindings.port,
    })
    .from(services)
    .leftJoin(
      bindings,
      and(
        eq(bindings.ownerId, ownerId),
        eq(bindings.projectId, projectId),
        eq(bindings.environmentId, environmentId),
        eq(bindings.sourceId, services.id),
        eq(bindings.enabled, true),
      ),
    )
    .where(owned(ownerId, { projectId, serviceId }));
  if (!rows.length) return null;
  const targets = new Map<string, number>();
  for (const row of rows) {
    if (row.id && row.port) targets.set(row.id, row.port);
  }

  // Private access and compatibility are independent. A job can rely on
  // the production API without having a private network grant for it.
  const versions: Record<string, string> = {};
  const api = rows[0]?.api;
  if (api?.linked) {
    if (api.environmentId !== environmentId) return null;
    targets.set(api.backendId, 8080);
  }
  for (const [id, port] of targets) {
    if (port === 5432) {
      if (!approval) return null;
      // Inspect the gateway's current readiness without waking an idle disk.
      const { writer } = await import("./postgres");
      try {
        const current = await writer(
          tx,
          { ownerId, projectId, environmentId, serviceId: id },
          approval,
          undefined,
          true,
        );
        if (current.sleeping || !current.canConnect) return null;
      } catch (error) {
        if (error instanceof SecretError) return null;
        throw error;
      }
    } else {
      const [backend] = await tx
        .select()
        .from(services)
        .where(
          and(
            owned(ownerId, { projectId, serviceId: id }),
            eq(services.kind, "backend"),
          ),
        );
      if (!backend || !releasesEnabled) return null;
      const current = servingApp(
        await productionApps(tx, backend, environmentId),
      );
      if (!current?.item.release?.image || !current.item.release.port)
        return null;
      if (api?.linked && id === api.backendId)
        versions[id] = current.item.release.id;
    }
  }
  return versions;
}

export function rollbackStandby(
  apps: Awaited<ReturnType<typeof productionApps>>,
  item: Start,
) {
  const previousId = item.release?.replaces;
  if (!previousId) return;
  return apps.find(
    (row) =>
      row.item.execution?.production === "standby" &&
      row.item.release?.id === previousId,
  );
}

// The action is part of what the owner saw. A delayed cancellation must
// never be interpreted as a request to stop a newly promoted service.
export function releaseAction(item: Start) {
  if (item.workload === "build") return "build";
  const role = item.execution?.production;
  if (role === "verifying") return "rollback";
  if (role === "retiring" || role === "standby") return "previous";
  if (item.release?.replaces && !item.release.resume && role !== "serving")
    return "replacement";
  return "service";
}

function active(row: Awaited<ReturnType<typeof latestRelease>>) {
  return (
    !!row &&
    ["queued", "waiting", "reserved", "recovery"].includes(row.item.state)
  );
}

function needsRecovery(row: Observation | undefined) {
  return (
    !!row &&
    row.item.state === "recovery" &&
    (row.unavailable ||
      ((row.expiredCheck || row.item.execution?.state !== "running") &&
        !row.pending))
  );
}

function finishedAppState(run: Start["execution"]) {
  if (!run) return "Start cancelled";
  if (!run.cleanupReceipt || !run.confirmedAt) return "Recovery required";
  if (run.production === "timedOut") return "Readiness timed out";
  if (run.production === "rolledBack") return "Rolled back";
  if (run.production === "failed") return "Rollback unavailable";
  if (run.production === "superseded") return "Superseded";
  if (run.production === "cancelled") return "Start cancelled";
  if (run.production === "checking") return "Readiness failed";
  return run.state === "stopped" ? "Stopped" : "Start failed";
}

function waitingStatus(reason: Start["reason"]) {
  if (reason === "storage")
    return "Waiting for persistent storage. Release unused capacity.";
  return reason === "allowance"
    ? "Waiting for compute allowance"
    : "Waiting for capacity";
}

function appState(row: Observation) {
  const { state, execution: run } = row.item;
  if (state === "waiting") return waitingStatus(row.item.reason);
  if (state === "reserved") return "Starting";
  if (state === "expired") return "Wait expired";
  if (state === "rejected") return "Start rejected";
  if (state === "released") return finishedAppState(run);
  if (needsRecovery(row)) return "Recovery required";
  if (run?.stopRequested) return "Stopping";
  if (run?.production === "standby") return "Standby";
  if (run?.production === "retiring") return "Stopping";
  if (isServing(row)) return "Serving";
  return "Checking readiness";
}

type AppStatus = {
  state: string;
  serving?: { commit: string; port: number };
};

// A failed or pending build must not hide a serving app or replace the
// published Job version. Read both in one query instead of polling each review.
export const appStatuses = Effect.fn("appStatuses")(function* (
  ownerId: string,
) {
  const rows = yield* Effect.tryPromise({
    try: () =>
      database
        .selectDistinctOn([starts.serviceId], {
          serviceId: starts.serviceId,
          item: {
            state: starts.state,
            reason: starts.reason,
            execution: starts.execution,
          },
          commit: sql<string>`${starts.release}->>'commit'`,
          port: sql<number>`(${starts.release}->>'port')::int`,
          jobVersion: JobReleases.version,
          ...checkStatus,
          pending: pendingCommand,
        })
        .from(starts)
        .innerJoin(Projects, eq(Projects.id, starts.projectId))
        .innerJoin(services, eq(services.id, starts.serviceId))
        .leftJoin(JobReleases, and(eq(starts.workload, "build"), releaseBuild))
        .where(
          and(
            eq(starts.ownerId, ownerId),
            eq(Projects.userId, ownerId),
            eq(Projects.resourceStatus, "active"),
            eq(Projects.productionEnvironmentId, starts.environmentId),
            eq(services.createdBy, ownerId),
            eq(services.projectId, Projects.id),
            isNull(services.retirement),
            isNotNull(starts.release),
            or(
              sql`${starts.workload} in ('frontend','backend') and ${starts.workload} = ${services.kind}::text`,
              and(eq(services.kind, "job"), isNotNull(JobReleases.version)),
            ),
          ),
        )
        .orderBy(
          starts.serviceId,
          desc(JobReleases.version),
          activeFirst,
          desc(
            sql`coalesce(${starts.execution}->>'production' in ('serving','verifying'), false)`,
          ),
          desc(starts.createdAt),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  const statuses: Record<string, AppStatus> = {};
  for (const row of rows) {
    if (row.jobVersion !== null) {
      statuses[row.serviceId] = { state: `Version ${row.jobVersion}` };
      continue;
    }

    const state = appState(row);
    statuses[row.serviceId] =
      state === "Serving"
        ? { state: "Running", serving: { commit: row.commit, port: row.port } }
        : { state };
  }
  return statuses;
});

async function serviceLog(
  tx: Tx,
  scope: ReturnType<typeof and>,
  service: Service,
) {
  if (service.kind !== "frontend" && service.kind !== "backend") return [];
  const guests = await releaseRows(tx, scope, service.kind)
    .orderBy(desc(starts.createdAt))
    .limit(10);
  return guests.flatMap((row) => {
    const { release, plan, requestId, createdAt } = row.item;
    if (
      !release?.port ||
      (!active(row) && row.ageDays >= planTerms(plan).logRetentionDays)
    )
      return [];
    return [
      {
        requestId,
        createdAt,
        commit: release.commit,
        port: release.port,
        state: appState(row),
      },
    ];
  });
}

// Both preview and admission hold the project lock. Recompute the review
// from current records, never from a client-supplied list of changes.
async function reviewRelease(
  tx: Tx,
  ownerId: string,
  environmentId: string,
  service: Service,
  requestId: string,
) {
  const scope = {
    ownerId,
    projectId: service.projectId,
    environmentId,
    serviceId: service.id,
  };
  const target = and(
    eq(starts.ownerId, ownerId),
    eq(starts.projectId, scope.projectId),
    eq(starts.environmentId, environmentId),
    eq(starts.serviceId, service.id),
    isNotNull(starts.release),
  );
  // A newly deployed console can receive releases before the first recovery
  // worker starts. An elapsed wait must no longer occupy the service slot.
  await tx
    .update(starts)
    .set({ state: "expired", reason: null })
    .where(and(target, expiredWait));
  // A prior publication still requires the existing compatibility review
  // even if its task metadata or independent cleanup evidence is missing.
  const [published] = await tx
    .select({ release: starts.release })
    .from(starts)
    .where(
      and(
        target,
        eq(starts.workload, "build"),
        eq(starts.state, "released"),
        sql`${starts.execution}->'publication'->>'image' is not null`,
      ),
    )
    .orderBy(desc(starts.createdAt))
    .limit(1);
  const apps = await productionApps(tx, service, environmentId);
  const serving = servingApp(apps)?.item.release;
  const access = await releaseAccess(tx, scope);
  const { inputs, installationId } = access;
  const lifecycle = await serviceState(
    tx,
    service,
    environmentId,
    apps,
    access,
  );
  const selected = selection(service);
  const previous = published?.release;
  const warnings: string[] = [];
  if (previous && previous.commit !== service.source?.commit) {
    warnings.push(
      `The last published commit was ${previous.commit.slice(0, 8)}.`,
    );
  } else if (previous && previous.sourceDigest !== selected) {
    warnings.push(
      "Source or hardware settings changed since the last publication.",
    );
  }
  if (previous && !isDeepStrictEqual(previous.buildInputs, inputs)) {
    warnings.push(buildSecretsChanged);
  }
  const holds = await compatibilityHolds(tx, ownerId, environmentId, service);
  const job = service.kind === "job";
  const confirmed = job ? await currentJobRelease(tx, scope) : undefined;
  const api = await jobApi(tx, service, environmentId);
  const requiresForce =
    holds.length > 0 ||
    !!confirmed ||
    ((job || service.kind === "backend") && !!previous);
  if (requiresForce) {
    warnings.push(
      job
        ? "Older jobs may be incompatible with this release. Held jobs stay paused."
        : "Older jobs may be incompatible with this API. Held jobs stay paused.",
    );
  }
  const decision: NonNullable<SourceRelease["apply"]>["decision"] =
    requiresForce ? "force" : warnings.length ? "acknowledge" : "apply";
  const reviewFor = (buildOnly: boolean) =>
    fingerprint([
      scope,
      requestId,
      selected,
      inputs,
      installationId,
      previous?.id,
      ...(job ? [confirmed?.releaseId] : []),
      ...(api?.linked ? [api.target] : []),
      service.kind,
      service.lastPushId,
      serving?.id,
      lifecycle?.target,
      buildOnly,
      warnings,
      holds,
      decision,
    ]);
  return {
    inputs,
    installationId,
    confirmed,
    api,
    target,
    apps,
    lifecycle,
    serving,
    busy:
      apps.length > 0 &&
      (!serving ||
        apps.length > 1 ||
        apps[0]?.item.execution?.production !== "serving"),
    proposal: {
      review: reviewFor(job),
      buildOnlyReview: serving ? reviewFor(true) : null,
      warnings,
      buildOnly: job,
      decision,
      job,
      held: holds.length,
      apiChange: job
        ? holds.find((row) => row.releaseId === confirmed?.releaseId)?.hold
            ?.apiChange
        : undefined,
    },
  };
}

export function buildSelection(
  service: Service,
  plan: string,
  id: string,
  installationId: number,
  inputs: SourceRelease["buildInputs"],
  buildOnly: boolean,
): SourceRelease {
  if (!service.source) throw new SourceUnavailable();
  const terms = planTerms(plan);
  const { repository, resolvedBranch, commit, repoId } = service.source;
  return {
    id,
    provenance: {
      repository,
      branch: resolvedBranch,
      outcome: "selected",
      port: selectedAppPort(service),
    },
    buildInputs: inputs,
    buildOnly,
    repoId,
    commit,
    installationId,
    sourceDigest: selection(service),
    archiveLimit: terms.maxOciArchiveBytes,
    unpackedLimit: terms.maxUnpackedImageBytes,
  };
}

function operation(build: Start) {
  const release = build.release;
  if (!release || build.workload !== "build") throw new ProjectUnavailable();
  return {
    requestId: build.requestId,
    state: build.state,
    reason: build.reason,
    commit: release.commit,
    buildOnly: release.buildOnly,
    selection: release.sourceDigest,
    outcome: release.provenance?.outcome,
    ...release.apply,
  };
}

export const requestRelease = Effect.fn("requestRelease")(function* (
  ownerId: string,
  input: typeof ReleaseRequest.Type,
) {
  if (!releasesEnabled) return yield* new SizeUnavailable();
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout='5s'`);
        const project = await lockProject(tx, ownerId, input.projectId);
        const { plan, terms } = await lockAccountPlan(tx, ownerId);
        const [service] = await tx
          .select()
          .from(services)
          .where(owned(ownerId, input))
          .for("update");
        if (!service) throw new ProjectUnavailable();
        const [existing] = await tx
          .select()
          .from(starts)
          .where(
            and(
              eq(starts.ownerId, ownerId),
              eq(starts.requestId, input.requestId),
            ),
          );
        if (existing) {
          if (
            existing.projectId !== project.id ||
            existing.serviceId !== service.id ||
            existing.environmentId !== project.environmentId ||
            existing.workload !== "build" ||
            !existing.release?.apply ||
            existing.release?.buildOnly !== (input.buildOnly ?? false) ||
            existing.release?.sourceDigest !== input.selection ||
            existing.release.apply?.decision !== input.decision ||
            existing.release.apply?.review !== input.review
          )
            throw new ProjectUnavailable();
          return operation(existing);
        }
        await requireIdle(tx, service.id, "build");
        const { inputs, installationId, busy, proposal, serving } =
          await reviewRelease(
            tx,
            ownerId,
            project.environmentId,
            service,
            input.requestId,
          );
        if (busy) throw new StartInProgress();
        if (!installationId || !service.source) throw new SourceUnavailable();
        const { decision } = proposal;
        const buildOnly = input.buildOnly ?? false;
        const review =
          buildOnly && serving ? proposal.buildOnlyReview : proposal.review;
        if (
          input.selection !== selection(service) ||
          !review ||
          input.review !== review ||
          input.decision !== decision ||
          (buildOnly !== proposal.buildOnly && !(buildOnly && serving))
        )
          throw new ReviewChanged();
        const hardware = platformHardware(
          terms,
          service.kind,
          "build",
          evidence,
        );
        if (!hardware || !runtimeChoice(service, plan, evidence))
          throw new SizeUnavailable();
        const reserved = await reserveRelease(
          tx,
          {
            ownerId,
            projectId: project.id,
            environmentId: project.environmentId,
            serviceId: service.id,
            plan,
          },
          "build",
          hardware,
          {
            ...buildSelection(
              service,
              plan,
              input.requestId,
              installationId,
              inputs,
              buildOnly,
            ),
            replaces: buildOnly ? undefined : serving?.id,
            apply: {
              decision,
              review,
              warnings: proposal.warnings,
            },
          },
          evidence,
        );
        return operation(reserved);
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ||
      cause instanceof ReviewChanged ||
      cause instanceof SourceUnavailable ||
      cause instanceof SizeUnavailable ||
      cause instanceof StartInProgress
        ? cause
        : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
});

// Resolve the actual installation and exact branch commit outside locks. Only the
// trusted broker stages content. Recheck local ownership and selection at claim.
export const stageSource = Effect.fn("stageSource")(
  function* (item: Start) {
    const release = item.release;
    if (!release || !releasesEnabled) return false;
    const [service] = yield* Effect.tryPromise(() =>
      database
        .select({ service: services })
        .from(services)
        .innerJoin(Projects, eq(Projects.id, services.projectId))
        .where(
          and(
            owned(item.ownerId, item),
            eq(Projects.userId, item.ownerId),
            eq(Projects.resourceStatus, "active"),
            eq(Projects.productionEnvironmentId, item.environmentId),
          ),
        ),
    );
    const source = service?.service.source;
    if (!source || selection(service.service) !== release.sourceDigest)
      return false;
    const verified = yield* readSource(item.ownerId, {
      ...source,
      projectId: item.projectId,
      serviceId: item.serviceId,
    });
    if (
      (release.push && !verified.verifiedApp) ||
      verified.installationId !== release.installationId ||
      !isDeepStrictEqual(verified.source, source)
    )
      return false;
    const now = yield* Clock.currentTimeMillis;
    const remaining = item.deadline.getTime() - now;
    if (remaining <= 0) return false;
    return yield* prepareBuildContext(
      {
        ownerId: item.ownerId,
        projectId: item.projectId,
        serviceId: item.serviceId,
        environmentId: item.environmentId,
        release: releasePayload(release),
        installationId: verified.installationId,
        rootDirectory: source.rootDirectory,
        ...(source.nodeVersion && { nodeVersion: source.nodeVersion }),
        installCommand: source.installCommand,
        buildCommand: source.buildCommand,
        startCommand: source.startCommand,
      },
      settings.sourcePublicKey,
    ).pipe(Effect.timeout(remaining));
  },
  Effect.timeout("100 seconds"),
  Effect.catch(() => Effect.succeed(false)),
);

// Use the same publication proof before stopping a writer and before
// issuing its replacement. The release can predate the current branch head.
export async function verifiedAppImage(tx: Tx, request: Start) {
  const release = request.release;
  if (
    !release ||
    (request.workload !== "frontend" && request.workload !== "backend")
  ) {
    return false;
  }
  const terms = planTerms(request.plan);
  const { image, port, slot, resume, ...source } = release;
  const receipt = release.provenance?.receipt;
  if (
    !image ||
    !slot ||
    !receipt ||
    receipt.bytes > terms.maxOciArchiveBytes ||
    receipt.unpacked > terms.maxUnpackedImageBytes ||
    release.supersededBy ||
    release.buildOnly ||
    port !== (release.provenance?.port ?? ports[request.workload]) ||
    release.archiveLimit !== terms.maxOciArchiveBytes ||
    release.unpackedLimit !== terms.maxUnpackedImageBytes ||
    (resume && resume.nodeId !== request.nodeId)
  )
    return false;
  const [origin] = await tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, request.ownerId),
        eq(starts.projectId, request.projectId),
        eq(starts.serviceId, request.serviceId),
        eq(starts.environmentId, request.environmentId),
        eq(starts.requestId, release.id),
        eq(starts.workload, "build"),
        resume ? undefined : eq(starts.plan, request.plan),
        eq(starts.state, "released"),
      ),
    );
  if (!origin) return false;
  // The signed publication stays bound to the original build limits.
  // A resumed guest gets today's limits after the verified image fits.
  const built = planTerms(origin.plan);
  return (
    !!origin.execution?.cleanupReceipt &&
    origin.execution.state === "stopped" &&
    !origin.release?.imageCleanup &&
    origin.execution.publication?.image === image &&
    origin.release?.provenance?.outcome === "published" &&
    isDeepStrictEqual(
      origin.execution.publication,
      origin.release.provenance.receipt,
    ) &&
    isDeepStrictEqual(origin.release, {
      ...source,
      archiveLimit: built.maxOciArchiveBytes,
      unpackedLimit: built.maxUnpackedImageBytes,
    })
  );
}

export async function validateRelease(
  tx: Tx,
  request: Start,
  service: Service,
) {
  const release = request.release;
  const terms = planTerms(request.plan);
  if (
    !releasesEnabled ||
    !release ||
    !service.source ||
    (release.push &&
      !release.resume &&
      !request.execution &&
      service.lastPushId !== release.id) ||
    release.archiveLimit !== terms.maxOciArchiveBytes ||
    release.unpackedLimit !== terms.maxUnpackedImageBytes ||
    (!release.resume &&
      (selection(service) !== release.sourceDigest ||
        release.provenance?.port !== selectedAppPort(service) ||
        service.source.commit !== release.commit)) ||
    service.source.repoId !== release.repoId ||
    (await currentInstallation(tx, request.ownerId)) !== release.installationId
  )
    throw new SizeUnavailable();

  if (request.workload === "build") {
    if (
      release.resume ||
      (service.kind === "job" && !release.buildOnly) ||
      release.image ||
      release.port !== undefined ||
      release.id !== request.requestId
    )
      throw new SizeUnavailable();
    return;
  }
  if (!(await verifiedAppImage(tx, request))) throw new SizeUnavailable();
  const { image, slot, resume } = release;
  const apps = await productionApps(tx, service, request.environmentId);
  const previous = servingApp(apps)?.item.release;
  if (resume) {
    // A newer branch head can be published while manually stopped.
    // Only an explicit operation on the last serving identity can reopen
    // that exact image. A pending build cannot use this path.
    const [operation] = await tx
      .select()
      .from(operations)
      .where(
        and(
          eq(operations.ownerId, request.ownerId),
          eq(operations.serviceId, request.serviceId),
        ),
      )
      .orderBy(desc(operations.version))
      .limit(1);
    if (
      !operation ||
      operation.operationId !== resume.operationId ||
      operation.action === "stop" ||
      (operation.action === "resize") !== !!resume.resize ||
      operation.targetRequestId !== resume.requestId ||
      operation.generation !== resume.generation
    )
      throw new SizeUnavailable();
    const [prior] = await tx
      .select()
      .from(starts)
      .where(
        and(
          eq(starts.ownerId, request.ownerId),
          eq(starts.projectId, request.projectId),
          eq(starts.environmentId, request.environmentId),
          eq(starts.serviceId, request.serviceId),
          eq(starts.workload, request.workload),
          eq(starts.requestId, resume.requestId),
          eq(starts.state, "released"),
        ),
      );
    if (
      !prior?.execution?.cleanupReceipt ||
      !prior.execution.confirmedAt ||
      prior.execution.production !== "serving" ||
      prior.execution.generation !== resume.generation ||
      prior.execution.volumeId !== resume.volumeId ||
      prior.execution.retainedVolumeId !== resume.volumeId ||
      prior.nodeId !== resume.nodeId ||
      request.nodeId !== resume.nodeId ||
      prior.release?.id !== release.id ||
      prior.release.image !== image ||
      prior.release.slot !== slot ||
      !isDeepStrictEqual(
        operation.action === "start" ? request.hardware : prior.hardware,
        service.hardware,
      ) ||
      !isDeepStrictEqual(
        operation.resizeHardware ?? prior.hardware,
        request.hardware,
      ) ||
      prior.hardware.storageBytes !== request.hardware.storageBytes
    )
      throw new SizeUnavailable();
  }
  const replaces = resume ? undefined : release.replaces;
  if (
    apps.length !== (replaces ? 2 : 1) ||
    previous?.id !== replaces ||
    (!resume && slot !== (previous?.slot === "a" ? "b" : "a")) ||
    (release.push && !resume && service.lastPushId !== release.id) ||
    !isDeepStrictEqual(await buildInputs(tx, request), release.buildInputs)
  )
    throw new SizeUnavailable();
}

// Commit a distinct runtime intent in the same transaction as build cleanup.
// An already held service slot is never evicted to make this release fit.
export async function queueImage(
  tx: Tx,
  build: Start,
  service: Service,
  image: string,
  evidence: unknown,
  currentPlan: string,
) {
  const release = build.release;
  const hardware = runtimeChoice(service, build.plan, evidence);
  if (
    !release ||
    release.supersededBy ||
    (release.push && service.lastPushId !== release.id) ||
    release.provenance?.outcome !== "published" ||
    !!release.imageCleanup ||
    release.provenance.receipt?.image !== image ||
    release.provenance.port !== selectedAppPort(service) ||
    !hardware ||
    selection(service) !== release.sourceDigest
  )
    return;
  if (service.kind === "job") {
    const access = await releaseAccess(tx, build);
    if (
      currentPlan !== build.plan ||
      release.installationId !== access.installationId ||
      !isDeepStrictEqual(release.buildInputs, access.inputs)
    )
      return;
    return publishJobRelease(tx, build, service);
  }
  if (
    release.buildOnly ||
    (service.kind !== "frontend" && service.kind !== "backend")
  )
    return;
  const apps = await productionApps(tx, service, build.environmentId);
  if (
    release.push &&
    (await serviceState(tx, service, build.environmentId, apps))?.desired ===
      "stopped"
  )
    return;
  const previous = servingApp(apps)?.item.release;
  if (
    apps.length !== (release.replaces ? 1 : 0) ||
    previous?.id !== release.replaces
  )
    return;
  const slot = previous?.slot === "a" ? "b" : "a";
  await reserveRelease(
    tx,
    build,
    service.kind,
    hardware,
    // Persist the port with the image so a policy edit cannot change the
    // signed scope of a subsequent heartbeat or stop.
    { ...release, image, slot, port: release.provenance.port },
    evidence,
  );
}

const publicationFailures = ["secret", "invalid", "image", "unconfirmed"];

function publicationStatus(build: Start) {
  const source = build.release!;
  const proof = source.provenance;
  if (!proof) return null;
  let outcome = proof.outcome;
  if (build.state === "released" && outcome === "publishing")
    outcome = "unconfirmed";
  if (
    build.execution?.state === "failed" &&
    (outcome === "staged" || outcome === "building")
  )
    outcome = "access";
  const messages = {
    selected: "Waiting for source verification",
    staged: "Source and dependencies checked",
    building: "Dependencies checked",
    dependencies:
      "Couldn’t verify dependencies. Check the lockfile and try again.",
    runtime:
      "Couldn’t verify a matching Node.js release. Check the version in Source or your repository and retry.",
    runtimeUnsafe:
      "This Node.js version has a security issue. Choose a patched version in Source.",
    source: "Source archive rejected. Check the source root and links.",
    access: "Build access changed. Review your plan, source and build secrets.",
    secret:
      "Private data found in the image or cache. Remove it and rotate the affected secrets.",
    invalid:
      "Image or cache could not be verified. Check the build output and size.",
    image: "Image scan failed. Update the image dependencies and try again.",
    publishing: "Checking publication",
    unconfirmed:
      "Could not confirm the published digest. The service is unchanged.",
    published: "Dependencies, image and cache checked",
    failed: proof.taskProblem ?? "Build failed before publication",
  };
  const sourceDenied =
    build.state === "rejected" &&
    build.reason === "source" &&
    outcome === "selected";
  const allowanceDenied =
    build.state === "rejected" && build.reason === "allowance";
  const publicationFailed = publicationFailures.includes(outcome);
  return {
    releaseId: source.id,
    automatic: !!source.push,
    apply: source.apply,
    repository: proof.repository,
    branch: proof.branch,
    commit: source.commit,
    archive: proof.archive,
    message: allowanceDenied
      ? "Check your allowance in Account before trying again."
      : sourceDenied
        ? "Source access could not be verified. Check GitHub and save the branch again."
        : messages[outcome],
    image: proof.receipt?.image,
    publicationFailed,
    problem:
      allowanceDenied ||
      sourceDenied ||
      publicationFailed ||
      [
        "dependencies",
        "runtime",
        "runtimeUnsafe",
        "source",
        "access",
        "failed",
      ].includes(outcome),
  };
}

function logFor(build: Start) {
  const run = build.execution;
  const lines = ["Requested commit " + build.release!.commit];
  const node = build.release?.provenance?.node;
  if (node) lines.push("Node.js " + node.version);
  if (run) lines.push("Rootless BuildKit requested");
  if (run?.bootId) lines.push("Build VM started");
  if (
    run?.stage === "exporting" ||
    run?.stage === "publishing" ||
    run?.publication
  )
    lines.push("Exporting OCI image");
  if (run?.publication)
    lines.push("Verified published image " + run.publication.image);
  if (run?.state === "failed")
    lines.push(
      publicationStatus(build)?.publicationFailed
        ? "Publication failed"
        : "Build failed before publication",
    );
  if (build.state === "rejected") {
    lines.push(
      build.reason === "source"
        ? (publicationStatus(build)?.message ??
            "Source access could not be verified. Check GitHub and save the branch again.")
        : "Build failed · Check hardware and allowance",
    );
  }
  if (build.state === "expired") lines.push("Capacity wait expired");
  if (run?.confirmedAt) lines.push("Build VM removed");
  return lines;
}

async function pushHistory(
  tx: Tx,
  target: ReturnType<typeof and>,
  status: string,
  job: boolean,
  buildId?: string,
  servingId?: string,
) {
  const rows = await tx
    .select({
      requestId: starts.requestId,
      commit: sql<string>`${starts.release}->>'commit'`,
      state: starts.state,
      reason: starts.reason,
      superseded: sql<boolean>`${starts.release}->>'supersededBy' is not null`,
      cancelled: sql<boolean>`${starts.execution} is null or ${starts.execution}->>'stopRequested' = 'true'`,
      published: sql<boolean>`${starts.execution}->'publication'->>'image' is not null`,
      outcome: sql<string>`${starts.release}->'provenance'->>'outcome'`,
      version: JobReleases.version,
    })
    .from(starts)
    .leftJoin(JobReleases, releaseBuild)
    .where(
      and(
        target,
        eq(starts.workload, "build"),
        sql`${starts.release}->'push' is not null`,
      ),
    )
    .orderBy(desc(starts.createdAt))
    .limit(20);

  return {
    queued: rows.find((push) => push.state === "queued")?.commit,
    pushes: rows.map((push) => {
      let label = "Build failed";
      if (push.state === "queued") label = "Queued";
      else if (push.state === "recovery" && buildId === push.requestId)
        label = status;
      else if (push.superseded) label = "Superseded";
      else if (push.requestId === servingId) label = "Serving";
      else if (push.published)
        label = job && !push.version ? "Release not applied" : "Published";
      else if (push.state === "reserved") label = "Checking source";
      else if (push.state === "waiting") label = waitingStatus(push.reason);
      else if (push.state === "expired") label = "Wait expired";
      else if (push.state === "rejected" && push.reason === "allowance")
        label = "Allowance exhausted";
      else if (push.state === "released" && push.cancelled) label = "Cancelled";
      else if (
        job &&
        push.state === "released" &&
        (push.outcome === "publishing" ||
          publicationFailures.includes(push.outcome))
      ) {
        label = "Publication failed";
      }
      return { requestId: push.requestId, commit: push.commit, label };
    }),
  };
}

const jobTarget = {
  projectId: ProjectId,
  serviceId: uuid,
};

export const JobHistoryTarget = Schema.Struct({
  ...jobTarget,
  before: Schema.optionalKey(uuid),
});

export const JobCompatibilityChange = Schema.Struct({
  ...jobTarget,
  environmentId: uuid,
  releaseId: uuid,
  review: digest,
  action: Schema.Literals(["flag", "resume"]),
});

// History and the write both resolve the same owned builds and live API
// while publication, routing and assignment are ordered by the project lock.
async function jobBuilds(
  tx: Tx,
  ownerId: string,
  target: typeof JobHistoryTarget.Type,
) {
  const project = await lockProject(tx, ownerId, target.projectId);
  const [service] = await tx
    .select()
    .from(services)
    .where(and(owned(ownerId, target), eq(services.kind, "job")))
    .for("share");
  if (!service) throw new ProjectUnavailable();
  const api = await jobApi(tx, service, project.environmentId);
  const builds = and(
    eq(starts.ownerId, ownerId),
    eq(starts.projectId, project.id),
    eq(starts.environmentId, project.environmentId),
    eq(starts.serviceId, service.id),
    eq(starts.workload, "build"),
    sql`${starts.release}->>'id' = ${starts.requestId}::text`,
  );
  return { project, service, api, builds };
}

// Use the live declaration, including an API awaiting its first release.
// Historical reasons on a hold can outlive the link that caused them.
export function jobCompatibility(
  build: Pick<
    Start,
    | "ownerId"
    | "projectId"
    | "environmentId"
    | "serviceId"
    | "requestId"
    | "release"
  >,
  job: Service,
  api: Awaited<ReturnType<typeof jobApi>>,
) {
  const { ownerId, projectId, environmentId, serviceId, requestId } = build;
  const scope = { projectId, environmentId, serviceId, releaseId: requestId };
  const linked = api?.linked ? api : null;
  const dependencies = linked
    ? { [linked.target.backendId]: linked.target.releaseId }
    : {};
  const hold = build.release?.compatibilityHold;
  const review = fingerprint([
    ownerId,
    scope,
    job.jobApi,
    dependencies,
    build.release?.apiDependencies,
    hold,
    // A delayed flag from before the last review cannot reopen the hold.
    build.release?.compatibilityReview?.holdId,
  ]);
  return {
    target: { ...scope, review },
    dependencies,
    linked,
    reviewedAt: build.release?.compatibilityReview?.reviewedAt,
    externalChange: hold?.externalChange,
    heldByVersion: hold?.jobRelease?.version,
  };
}

function reviewedRelease(
  action: (typeof JobCompatibilityChange.Type)["action"],
  hold: SourceRelease["compatibilityHold"],
  current: ReturnType<typeof jobCompatibility>,
) {
  const dependencies = JSON.stringify(current.dependencies);
  if (action === "flag") {
    // Preserve all reasons. A second external deployment needs fresh review
    // even when the job and its NMT backend have not changed.
    const prior = sql`${starts.release}->'compatibilityHold'`;
    return sql`jsonb_set(${starts.release}, '{compatibilityHold}',
      coalesce(${prior}, '{}'::jsonb) || jsonb_build_object(
        'id', gen_random_uuid(),
        'externalChange', clock_timestamp(),
        'dependencies', coalesce(${prior}->'dependencies', '{}'::jsonb)
          || ${dependencies}::jsonb
      ))`;
  }
  if (action !== "resume" || !hold) throw new ReviewChanged();

  // Remove only the compatibility gate. Normal delivery still checks
  // the accepted pin, deadline, retry decision, allowance and capacity.
  return sql`(${starts.release} - 'compatibilityHold') || jsonb_build_object(
    'apiDependencies', ${dependencies}::jsonb,
    'compatibilityReview', jsonb_build_object(
      'holdId', ${hold.id}::uuid,
      'dependencies', ${dependencies}::jsonb,
      'reviewedAt', clock_timestamp()
    )
  )`;
}

export const changeJobCompatibility = Effect.fn("changeJobCompatibility")(
  function* (ownerId: string, input: typeof JobCompatibilityChange.Type) {
    return yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          const { project, service, api, builds } = await jobBuilds(
            tx,
            ownerId,
            input,
          );
          if (project.environmentId !== input.environmentId)
            throw new ProjectUnavailable();
          const target = and(
            builds,
            eq(starts.requestId, input.releaseId),
            eq(starts.state, "released"),
          );
          const [row] = await tx
            .select({ build: starts })
            .from(starts)
            .innerJoin(JobReleases, releaseBuild)
            .where(target)
            .for("update", { of: starts });
          if (!row) throw new ProjectUnavailable();
          const current = jobCompatibility(row.build, service, api);
          const hold = row.build.release?.compatibilityHold;
          if (current.target.review !== input.review) throw new ReviewChanged();

          await tx
            .update(starts)
            .set({ release: reviewedRelease(input.action, hold, current) })
            .where(target);
        }),
      catch: (cause) =>
        cause instanceof ReviewChanged || cause instanceof ProjectUnavailable
          ? cause
          : new DefinitionUnavailable(),
    }).pipe(Effect.uninterruptible);
  },
);

function jobOutcome(build: Start, version?: number) {
  if (version) return "Version " + version;
  if (build.release?.supersededBy) return "Superseded";
  if (build.state === "expired") return "Wait expired";
  if (build.state === "rejected") {
    return build.reason === "allowance"
      ? "Allowance exhausted"
      : "Build rejected";
  }
  if (!build.execution || build.execution.stopRequested) return "Cancelled";
  if (build.execution.publication) return "Release not applied";
  return publicationStatus(build)?.publicationFailed
    ? "Publication failed"
    : "Build failed";
}

// Load full implementation identities only when the owner opens history.
export const jobHistory = Effect.fn("jobHistory")(function* (
  ownerId: string,
  target: typeof JobHistoryTarget.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { project, service, api, builds } = await jobBuilds(
          tx,
          ownerId,
          target,
        );
        const rows = await tx
          .select({ build: starts, published: JobReleases })
          .from(starts)
          .leftJoin(JobReleases, releaseBuild)
          .where(
            and(
              builds,
              sql`${starts.state} in ('released', 'rejected', 'expired')`,
              target.before
                ? sql`(${starts.createdAt}, ${starts.requestId}) < (
                    select b."createdAt", b."requestId" from "ResourceStarts" b
                    where b."ownerId"=${ownerId} and b."projectId"=${project.id}
                      and b."serviceId"=${service.id} and b."environmentId"=${project.environmentId}
                      and b.workload='build' and b."requestId"=${target.before}
                  )`
                : undefined,
            ),
          )
          .orderBy(desc(starts.createdAt), desc(starts.requestId))
          .limit(20);
        return rows.map(({ build, published }) => {
          const code = published?.implementation;
          const provenance = publicationStatus(build);
          return {
            releaseId: build.requestId,
            createdAt: build.createdAt,
            automatic: !!build.release?.push,
            label: jobOutcome(build, published?.version),
            held: !!build.release?.compatibilityHold,
            compatibility: published
              ? jobCompatibility(build, service, api)
              : null,
            apiDependencies: build.release?.apiDependencies,
            apiChange: build.release?.compatibilityHold?.apiChange,
            repository: code?.repository ?? provenance?.repository,
            branch: code?.branch ?? provenance?.branch,
            commit: code?.commit ?? build.release!.commit,
            sourceDigest: code?.sourceDigest ?? build.release!.sourceDigest,
            archive: code?.archive ?? provenance?.archive,
            image: code?.image ?? provenance?.image,
            root: code?.registration.rootDirectory,
            tasks: code?.registration.tasks.map(
              ({ id, module, exportName }) => ({
                id,
                module,
                exportName,
              }),
            ),
          };
        });
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ? cause : new DefinitionUnavailable(),
  });
});

export const ApiDependencyChange = Schema.Struct({
  ...jobTarget,
  environmentId: uuid,
  backendId: uuid,
  releaseId: Schema.NullOr(uuid),
  revision: Schema.NullOr(uuid),
  linked: Schema.Boolean,
});

export const changeApiDependency = Effect.fn("changeApiDependency")(function* (
  ownerId: string,
  input: typeof ApiDependencyChange.Type,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project = await lockProject(tx, ownerId, input.projectId);
        if (project.environmentId !== input.environmentId)
          throw new ProjectUnavailable();
        const [job] = await tx
          .select()
          .from(services)
          .where(and(owned(ownerId, input), eq(services.kind, "job")))
          .for("update");
        if (!job) throw new ProjectUnavailable();
        const api = await jobApi(tx, job, project.environmentId);
        if (!api || api.target.backendId !== input.backendId)
          throw new ProjectUnavailable();
        if (
          api.target.revision !== input.revision ||
          api.target.releaseId !== input.releaseId
        )
          throw new ReviewChanged();
        if (api.linked === input.linked) return;
        await tx
          .update(services)
          .set({
            jobApi: {
              environmentId: project.environmentId,
              backendId: api.target.backendId,
              linked: input.linked,
              revision: randomUUID(),
            },
          })
          .where(eq(services.id, job.id));
        await bindJobApi(tx, job, { ...api, linked: input.linked });
      }),
    catch: (cause) =>
      cause instanceof ReviewChanged || cause instanceof ProjectUnavailable
        ? cause
        : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
});

export const changeTaskSettings = Effect.fn("changeTaskSettings")(function* (
  ownerId: string,
  input: typeof TaskSettingsChange.Type,
) {
  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project = await lockProject(tx, ownerId, input.projectId);
        if (project.environmentId !== input.environmentId)
          throw new ProjectUnavailable();
        const { terms } = await lockAccountPlan(tx, ownerId);
        const [service] = await tx
          .select()
          .from(services)
          .where(and(owned(ownerId, input), eq(services.kind, "job")))
          .for("update");
        if (!service) throw new ProjectUnavailable();
        const review = await reviewRelease(
          tx,
          ownerId,
          project.environmentId,
          service,
          input.registrationId,
        );
        const registration = await jobRegistration(
          tx,
          service,
          project.environmentId,
          review.installationId,
          selection(service),
          review.confirmed,
          hardwareChoices(terms, "job", evidence),
        );
        if (
          !registration?.target ||
          registration.target.registrationId !== input.registrationId ||
          registration.target.revision !== input.revision ||
          (registration.revokeOnly &&
            (!("consumerId" in input) || input.enabled))
        ) {
          throw new ReviewChanged();
        }
        await updateTaskSettings(tx, service, registration, input);
      }),
    catch: (cause) =>
      cause instanceof ReviewChanged ||
      cause instanceof ProjectUnavailable ||
      cause instanceof SizeUnavailable
        ? cause
        : new DefinitionUnavailable(),
  }).pipe(Effect.uninterruptible);
});

export const releaseStatus = Effect.fn("releaseStatus")(function* (
  ownerId: string,
  input: Target,
) {
  const evidence = yield* RuntimeEvidence;
  const approval = yield* PostgresAdmission;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const project = await lockProject(tx, ownerId, input.projectId);
        const [row] = await tx
          .select({
            service: services,
            exhausted: computeExhaustedFor(services.createdBy),
          })
          .from(services)
          .where(owned(ownerId, input));
        if (!row) throw new ProjectUnavailable();
        const { service, exhausted } = row;
        const {
          proposal,
          apps,
          serving,
          busy,
          target,
          lifecycle,
          confirmed,
          api,
          installationId,
        } = await reviewRelease(
          tx,
          ownerId,
          project.environmentId,
          service,
          input.requestId,
        );
        const build = await latestRelease(tx, target, "build");
        const app =
          build && (service.kind === "frontend" || service.kind === "backend")
            ? await latestRelease(
                tx,
                and(
                  target,
                  sql`${starts.release}->>'id' = ${build.item.requestId}`,
                ),
                service.kind,
              )
            : undefined;
        const [requested] = await tx
          .select()
          .from(starts)
          .where(
            and(
              target,
              eq(starts.workload, "build"),
              eq(starts.requestId, input.requestId),
            ),
          );
        const current = app ?? build;
        const run = current?.item.execution;
        const provenance = build ? publicationStatus(build.item) : null;
        let status = "Not running";
        if (current) {
          if (current.item.state === "queued") status = "Queued";
          else if (current.item.state === "expired") status = "Wait expired";
          else if (current.item.state === "waiting")
            status = waitingStatus(current.item.reason);
          else if (
            current.item.state === "rejected" &&
            current.item.reason === "allowance"
          )
            status = "Compute allowance exhausted";
          else if (current.item.state === "reserved")
            status = current === build ? "Checking source" : "Starting";
          else if (current.item.state === "recovery") {
            if (needsRecovery(current)) status = "Recovery required";
            else if (run?.stopRequested) status = "Stopping";
            else if (current === build && !run?.stage)
              status = "Starting build";
            else if (current === build)
              status = run?.stage === "publishing" ? "Publishing" : "Building";
            else if (run?.production === "verifying")
              status = "Verifying release";
            else if (run?.production === "serving") {
              if (!serving || apps.some(needsRecovery))
                status = "Recovery required";
              else
                status =
                  apps.length > 1 ? "Removing previous version" : "Running";
            } else if (run?.production === "rolledBack")
              status = "Rolled back · Cleaning up";
            else if (run?.production === "superseded") status = "Superseded";
            else status = "Checking readiness";
          } else if (current === build) {
            if (run?.publication) {
              if (service.kind === "job") {
                status =
                  confirmed?.releaseId === current.item.requestId
                    ? "Job image published"
                    : jobOutcome(current.item);
              } else {
                const cleanup = current.item.release?.imageCleanup;
                if (cleanup?.state === "removed") {
                  status = "Image removed · Service unchanged";
                } else if (cleanup) {
                  status = "Image unavailable · Service unchanged";
                } else {
                  status = "Image ready · Service unchanged";
                }
              }
            } else if (
              run?.stopRequested ||
              (current.item.state === "released" && !run)
            ) {
              status = "Build cancelled";
            } else {
              status = provenance?.publicationFailed
                ? "Publication failed"
                : "Build failed";
            }
          } else {
            const outcome = appState(current);
            status = outcome === "Stopped" ? "Service stopped" : outcome;
          }
        }
        if (lifecycle?.resizeFailed && !active(build)) {
          status = "Resize failed";
        }
        if (run?.quotaStop && current?.item.state === "released") {
          if (exhausted) status = "Compute allowance exhausted";
          else if (lifecycle?.desired === "stopped") status = "Service stopped";
          else if (current === app && lifecycle?.canStart) {
            const ready = await readyDependencies(tx, current.item, approval);
            status = ready ? "Waiting to restart" : "Waiting for a dependency";
          } else status = "Stopped after compute ran out";
        }
        const source = service.source;
        const [account] = await tx
          .select({ plan: effectivePlan })
          .from(UserAccounts)
          .where(eq(UserAccounts.ownerId, ownerId));
        const hardware =
          !!account && !!runtimeChoice(service, account.plan, evidence);
        if (
          !hardware &&
          account &&
          lifecycle?.observed === "stopped" &&
          lifecycle.desired === "running" &&
          !exhausted &&
          !busy
        ) {
          status = "Paused · Size unavailable on " + account.plan;
        }
        let choices: ServiceHardware[] = [];
        let scheduleLimit = 0;
        if (service.kind === "job" && account) {
          scheduleLimit = planTerms(account.plan).maxSchedules;
          choices = hardwareChoices(planTerms(account.plan), "job", evidence);
        }
        const history = await pushHistory(
          tx,
          target,
          status,
          proposal.job,
          build?.item.requestId,
          serving?.id,
        );

        function control(row: typeof app) {
          if (!row || row.unavailable || !active(row)) return null;
          const intent = releaseAction(row.item);
          if (
            row.item.execution?.production === "standby" ||
            (intent === "previous" && !needsRecovery(row))
          )
            return null;
          if (intent === "service" && apps.length > 1) return null;
          const check = needsRecovery(row);
          const canStop =
            intent === "service" &&
            (row.item.release?.resume ||
              row.item.execution?.production === "serving")
              ? check && !!row.item.execution?.stopRequested
              : intent !== "rollback" ||
                healthy(rollbackStandby(apps, row.item));
          if (!check && !canStop) return null;
          return {
            intent,
            check,
            canStop,
            requestId: row.item.requestId,
            releaseId: row.item.release!.id,
            build: row.item.workload === "build",
          } as const;
        }
        const buildLogExpired =
          !!build &&
          !active(build) &&
          build.ageDays >= planTerms(build.item.plan).logRetentionDays;
        const job =
          confirmed && service.kind === "job"
            ? {
                projectId: project.id,
                environmentId: project.environmentId,
                serviceId: service.id,
              }
            : null;
        return {
          enabled: releasesEnabled,
          waitingForHost:
            current?.item.state === "waiting" && current.item.reason === "host",
          exhausted,
          api,
          lifecycle,
          ...history,
          requested: requested ? operation(requested) : null,
          proposal,
          repository: source?.repository,
          branch: source?.resolvedBranch,
          port: selectedAppPort(service),
          selection: selection(service),
          commit: source?.commit,
          provenance,
          hardware,
          recentRuns: job ? await recentTaskRuns(tx, { ownerId, ...job }) : [],
          schedules: job
            ? {
                target: job,
                enabled: releasesEnabled && settings.taskExecution,
                minimumMinutes: minimumScheduleMinutes,
                limit: scheduleLimit,
                items: await serviceSchedules(tx, { ownerId, ...job }),
              }
            : null,
          registration: await jobRegistration(
            tx,
            service,
            project.environmentId,
            installationId,
            selection(service),
            confirmed,
            choices,
          ),
          status,
          serving: serving
            ? {
                id: serving.id,
                commit: serving.commit,
                image: serving.image,
                port: serving.port,
              }
            : null,
          serviceLog: await serviceLog(tx, target, service),
          buildLogExpired,
          log: build && !buildLogExpired ? logFor(build.item) : [],
          controls: [
            control(build),
            ...apps.filter((row) => row.item.release).map(control),
          ].filter((item) => item !== null),
          checkService: apps.some(needsRecovery),
          stopped:
            apps.length === 0 &&
            !!build &&
            (service.kind === "frontend" || service.kind === "backend") &&
            (await latestRelease(tx, target, service.kind))?.item.execution
              ?.state === "stopped",
          busy: active(build) || busy,
        };
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ? cause : new DefinitionUnavailable(),
  });
});
