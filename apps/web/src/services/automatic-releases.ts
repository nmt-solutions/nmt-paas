import "server-only";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, inArray, ne, sql } from "@repo/database/drizzle-orm";
import {
  GithubAppInstallations as installations,
  ProjectServices as services,
  Projects,
  ResourceStarts as starts,
  type SourceRelease,
  type ServiceSource,
} from "@repo/database/schema";
import { lockAccountPlan } from "./account";
import { platformHardware } from "./hardware-profiles";
import {
  commitId,
  resolveSource,
  SourceUnavailable,
} from "./production-source";
import { DefinitionUnavailable, lockProject } from "./project-definitions";
import { buildInputs } from "./scoped-secrets";
import { reserve } from "./resource-starts";
import { serviceState } from "./service-lifecycle";
import { RuntimeEvidence } from "./service-hardware";
import {
  buildSelection,
  currentInstallation,
  productionApps,
  servingApp,
  releasesEnabled,
  reserveRelease,
  runtimeChoice,
  selection,
} from "./source-releases";

const id = Schema.Int.check(Schema.isGreaterThan(0));
export const Push = Schema.Struct({
  installation: Schema.Struct({ id }),
  repository: Schema.Struct({ id, full_name: Schema.NonEmptyString }),
  ref: Schema.NonEmptyString,
  after: Schema.Union([
    commitId,
    Schema.Literal("0000000000000000000000000000000000000000"),
  ]),
  deleted: Schema.Boolean,
});

type Event = typeof Push.Type;
type Receipt = Pick<NonNullable<SourceRelease["push"]>, "digest" | "delivery">;
type Service = typeof services.$inferSelect;
type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;

type Scope = Pick<
  Start,
  "ownerId" | "projectId" | "environmentId" | "serviceId"
>;

function releaseScope(scope: Scope) {
  return and(
    eq(starts.ownerId, scope.ownerId),
    eq(starts.projectId, scope.projectId),
    eq(starts.serviceId, scope.serviceId),
    eq(starts.environmentId, scope.environmentId),
  );
}

async function activeBuild(tx: Tx, scope: Scope) {
  const [build] = await tx
    .select()
    .from(starts)
    .where(
      and(
        releaseScope(scope),
        eq(starts.workload, "build"),
        inArray(starts.state, ["waiting", "reserved", "recovery"]),
      ),
    )
    .for("update");
  return build;
}

function candidates(event: Event) {
  return database
    .selectDistinct({
      service: services,
      environmentId: Projects.productionEnvironmentId,
    })
    .from(services)
    .innerJoin(Projects, eq(Projects.id, services.projectId))
    .innerJoin(installations, eq(installations.userId, Projects.userId))
    .where(
      and(
        eq(Projects.resourceStatus, "active"),
        eq(Projects.userId, services.createdBy),
        isNull(services.retirement),
        eq(installations.resourceStatus, "active"),
        eq(installations.state, "completed"),
        eq(installations.installationId, event.installation.id),
        ne(services.kind, "database"),
        sql`${services.source}->>'repoId' = ${String(event.repository.id)}`,
        sql`(${services.source}->>'branch' is null or ${services.source}->>'branch' = ${event.ref.slice("refs/heads/".length)})`,
      ),
    );
}

async function alreadyReceived(
  tx: Tx,
  scope: Scope,
  lastPushId: string | null,
  source: ServiceSource,
  push: Receipt,
) {
  const target = releaseScope(scope);
  // The delivery header is not signed. Also deduplicate the body and
  // equivalent notifications for the same current repository head.
  const [duplicate] = await tx
    .select({ id: starts.requestId })
    .from(starts)
    .where(
      and(
        target,
        eq(starts.workload, "build"),
        sql`(${starts.release}->'push'->>'delivery' = ${push.delivery}
            or ${starts.release}->'push'->>'digest' = ${push.digest}
            or (${starts.requestId} = ${lastPushId}::uuid
              and ${starts.release}->>'repoId' = ${String(source.repoId)}
              and ${starts.release}->'provenance'->>'branch' = ${source.resolvedBranch}
              and ${starts.release}->>'commit' = ${source.commit}))`,
      ),
    )
    .limit(1);

  return !!duplicate;
}

async function supersedePending(tx: Tx, scope: Scope, requestId: string) {
  const target = releaseScope(scope);
  // Fence both the build history and its guest before a late ready reply
  // can select the previous head. A live guest still needs an exact stop.
  const candidates = await tx
    .select()
    .from(starts)
    .where(
      and(
        target,
        inArray(starts.workload, ["frontend", "backend"]),
        sql`${starts.release} is not null and ${starts.release}->'resume' is null and (${starts.state} in ('waiting','reserved')
      or (${starts.state}='recovery' and ${starts.execution}->>'production'='checking'))`,
      ),
    )
    .for("update");
  for (const candidate of candidates) {
    await tx
      .update(starts)
      .set({
        release: sql`jsonb_set(${starts.release},'{supersededBy}',to_jsonb(${requestId}::text))`,
      })
      .where(and(target, eq(starts.requestId, candidate.release!.id)));
    await tx
      .update(starts)
      .set({
        state: candidate.execution ? "recovery" : "released",
        reason: null,
        release: { ...candidate.release!, supersededBy: requestId },
        execution: candidate.execution
          ? { ...candidate.execution, production: "superseded" }
          : null,
      })
      .where(and(target, eq(starts.requestId, candidate.requestId)));
  }
  // A reservation without an issued grant can be returned immediately.
  // Never free a running or uncertain execution on a branch update.
  await tx
    .update(starts)
    .set({
      state: "released",
      reason: null,
      release: sql`jsonb_set(${starts.release}, '{supersededBy}', to_jsonb(${requestId}::text))`,
    })
    .where(
      and(
        target,
        inArray(starts.state, ["queued", "waiting", "reserved"]),
        eq(starts.workload, "build"),
        sql`${starts.release}->'push' is not null`,
      ),
    );
  const active = await activeBuild(tx, scope);
  if (active?.release) {
    // Preserve the signed build, its exact source and its cleanup. A
    // later receipt can finish this build but can no longer start it.
    await tx
      .update(starts)
      .set({
        release: { ...active.release, supersededBy: requestId },
      })
      .where(and(target, eq(starts.requestId, active.requestId)));
  }
  return !!active;
}

const verifyService = Effect.fn("verifyService")(function* (
  snapshot: Service,
  environmentId: string,
  event: Event,
  push: Receipt,
) {
  const source = snapshot.source;
  if (!source || source.repoId !== event.repository.id) return;
  // Jobs can use the evidence-backed Free default. The same runtimeChoice
  // check as manual Apply still runs under the owner lock below.
  if (snapshot.kind !== "job" && !snapshot.hardware) return;
  const { createdBy: ownerId, projectId, id: serviceId } = snapshot;
  const scope = { ownerId, projectId, serviceId, environmentId };
  const verified = yield* Effect.tryPromise({
    try: () => resolveSource(ownerId, { ...source, projectId, serviceId }),
    catch: () => new SourceUnavailable(),
  }).pipe(Effect.timeout("15 seconds"));
  if (
    !verified.verifiedApp ||
    verified.installationId !== event.installation.id ||
    verified.source.repository !== event.repository.full_name ||
    "refs/heads/" + verified.source.resolvedBranch !== event.ref ||
    verified.source.commit !== event.after
  )
    return;

  const evidence = yield* RuntimeEvidence;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout='5s'`);
        const project = await lockProject(tx, ownerId, projectId);
        if (project.environmentId !== environmentId) return;
        const { plan, terms } = await lockAccountPlan(tx, ownerId);
        const [service] = await tx
          .select()
          .from(services)
          .where(eq(services.id, serviceId))
          .for("update");
        if (
          !service ||
          service.retirement ||
          service.createdBy !== ownerId ||
          service.projectId !== projectId ||
          (await currentInstallation(tx, ownerId)) !== verified.installationId
        )
          return;

        if (
          await alreadyReceived(
            tx,
            scope,
            service.lastPushId,
            verified.source,
            push,
          )
        )
          return;

        // A concurrent delivery can change the desired head while GitHub
        // answers. Retry with a fresh read outside the transaction.
        if (!isDeepStrictEqual(service, snapshot)) return service;
        const hardware = platformHardware(
          terms,
          service.kind,
          "build",
          evidence,
        );
        if (!hardware || !runtimeChoice(service, plan, evidence)) return;
        const requestId = randomUUID();
        const building = await supersedePending(tx, scope, requestId);
        const apps = await productionApps(tx, service, environmentId);
        const lifecycle = await serviceState(tx, service, environmentId, apps);
        const live = servingApp(apps);
        const queued =
          building ||
          apps.some(
            (row) =>
              row !== live || row.item.execution?.production !== "serving",
          );

        // Keep the active build's selection unchanged through the broker's
        // final authority check. The queued record pins the next selection.
        const [selected] = await tx
          .update(services)
          .set({
            lastPushId: requestId,
            source: queued ? service.source : verified.source,
          })
          .where(eq(services.id, serviceId))
          .returning();
        if (!selected) throw new DefinitionUnavailable();
        // Keep the stored JSONB key order used in the existing selection
        // fingerprint, including while the active commit remains pinned.
        const release = buildSelection(
          { ...selected, source: { ...source, ...verified.source } },
          plan,
          requestId,
          verified.installationId,
          await buildInputs(tx, scope),
          service.kind === "job" || lifecycle?.desired === "stopped",
        );
        release.replaces = live?.item.release?.id;
        release.push = { ...push, previousSelection: selection(service) };
        await reserveRelease(
          tx,
          { ...scope, plan },
          "build",
          hardware,
          release,
          evidence,
          queued,
        );
      }),
    catch: () => new DefinitionUnavailable(),
  });
});

async function admitNext(tx: Tx, pending: Start, evidence: unknown) {
  const { ownerId, projectId, serviceId, requestId } = pending;
  await tx.execute(sql`set local lock_timeout='5s'`);
  const project = await lockProject(tx, ownerId, projectId);
  if (project.environmentId !== pending.environmentId) return;
  const { plan, terms } = await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select()
    .from(services)
    .where(
      and(
        eq(services.id, serviceId),
        eq(services.projectId, projectId),
        eq(services.createdBy, ownerId),
        isNull(services.retirement),
      ),
    )
    .for("update");
  if (
    !service ||
    service.lastPushId !== requestId ||
    (await activeBuild(tx, pending))
  )
    return;
  const key = and(
    releaseScope(pending),
    eq(starts.requestId, requestId),
    eq(starts.state, "queued"),
    sql`${starts.deadline} > clock_timestamp()`,
  );
  const [next] = await tx.select().from(starts).where(key).for("update");
  if (!next) return;
  const apps = await productionApps(tx, service, pending.environmentId);
  const live = servingApp(apps);
  if (
    apps.some(
      (row) => row !== live || row.item.execution?.production !== "serving",
    )
  )
    return;
  const { release } = next;
  if (
    !release?.push ||
    !release.provenance ||
    !service.source ||
    selection(service) !== release.push.previousSelection ||
    (await currentInstallation(tx, ownerId)) !== release.installationId ||
    !isDeepStrictEqual(await buildInputs(tx, next), release.buildInputs)
  ) {
    await tx
      .update(starts)
      .set({ state: "rejected", reason: "source" })
      .where(key);
    return;
  }
  if (
    plan !== next.plan ||
    !runtimeChoice(service, plan, evidence) ||
    !isDeepStrictEqual(
      platformHardware(terms, service.kind, "build", evidence),
      next.hardware,
    )
  ) {
    await tx
      .update(starts)
      .set({ state: "rejected", reason: "size" })
      .where(key);
    return;
  }
  const [selected] = await tx
    .update(services)
    .set({
      source: {
        ...service.source,
        repository: release.provenance.repository,
        resolvedBranch: release.provenance.branch,
        commit: release.commit,
      },
    })
    .where(eq(services.id, serviceId))
    .returning();
  if (!selected || selection(selected) !== release.sourceDigest)
    throw new DefinitionUnavailable();
  const [waiting] = await tx
    .update(starts)
    .set({
      state: "waiting",
      reason: "host",
      release: { ...release, replaces: live?.item.release?.id },
    })
    .where(key)
    .returning();
  if (!waiting) throw new DefinitionUnavailable();
  await reserve(tx, waiting, evidence);
}

// Re-read durable work after a restart, cancellation or confirmed cleanup.
export const admitQueuedPushes = Effect.fn("admitQueuedPushes")(function* () {
  const evidence = yield* RuntimeEvidence;
  const pending = yield* Effect.tryPromise({
    try: () =>
      database
        .select()
        .from(starts)
        .where(
          and(
            eq(starts.state, "queued"),
            sql`${starts.deadline} > clock_timestamp()`,
            sql`not exists (
              select 1 from "ResourceStarts" b
              where b."serviceId" = "ResourceStarts"."serviceId"
                and b.workload = 'build'
                and b.state in ('waiting','reserved','recovery')
            )`,
          ),
        ),
    catch: () => new DefinitionUnavailable(),
  });
  yield* Effect.forEach(
    pending,
    (item) =>
      Effect.tryPromise({
        try: () => database.transaction((tx) => admitNext(tx, item, evidence)),
        catch: () => new DefinitionUnavailable(),
      }).pipe(Effect.ignore),
    { concurrency: 4, discard: true },
  );
});

export const acceptPush = Effect.fn("acceptPush")(function* (
  event: Event,
  push: Receipt,
) {
  if (!releasesEnabled || !Schema.is(commitId)(event.after)) return;
  const targets = yield* Effect.tryPromise({
    try: () => candidates(event),
    catch: () => new DefinitionUnavailable(),
  });
  const [, failures] = yield* Effect.partition(
    targets,
    ({ service, environmentId }) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt++) {
          const changed = yield* verifyService(
            service,
            environmentId,
            event,
            push,
          );
          if (!changed) return;
          service = changed;
        }
        return yield* new DefinitionUnavailable();
      }),
    { concurrency: 4 },
  );
  if (failures.length) return yield* new DefinitionUnavailable();
});
