import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { database } from "@repo/database";
import { and, eq, inArray, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  Projects,
  ResourceStarts as starts,
  WorkloadNodes as nodes,
  type SourceRelease,
} from "@repo/database/schema";
import { verifiedPublication } from "./publication/evidence";
import config from "../config/image-cleanup.json";
import { lockProject } from "./project-definitions";
import { imagePartition } from "./publication/registry";
import { RegistryCleaner } from "./registry-cleaner";
import { releasesEnabled } from "./source-releases";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];

export class CleanupUnavailable extends Schema.TaggedError<CleanupUnavailable>()(
  "CleanupUnavailable",
  {},
) {}

type Cleanup = NonNullable<SourceRelease["imageCleanup"]>;
const uuid = Schema.String.check(Schema.isUUID());
export const CleanupSelection = Schema.Struct({
  serviceId: uuid,
  revision: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  previous: Schema.NullOr(uuid),
});
type Selection = typeof CleanupSelection.Type;

async function inventory(tx: Tx, operatorId: string, serviceId?: string) {
  const rows = await tx
    .select({
      build: starts,
      node: nodes,
      service: ProjectServices.name,
      project: Projects.name,
      current: sql<boolean>`exists (
      select 1 from "JobReleases" j
      where j."serviceId"=${starts.serviceId}
        and (j."releaseId"=${starts.requestId}
          or j.implementation->>'image'=${starts.release} #>> '{provenance,receipt,image}')
        and not exists (
          select 1 from "JobReleases" newer
          join "ResourceStarts" b on b."ownerId"=newer."ownerId"
            and b."requestId"=newer."releaseId" and b."serviceId"=newer."serviceId"
          where newer."serviceId"=j."serviceId" and newer."ownerId"=j."ownerId"
            and b.workload='build' and b."projectId"=${starts.projectId}
            and b."environmentId"=${starts.environmentId} and newer.version>j.version
        )
    )`,
      // A pin may precede the run. Terminal rows can still have a customer
      // hook, or an attempt awaiting positive confirmation of cleanup.
      pinned: sql<boolean>`exists (
      select 1 from "TaskReleasePins" p
      left join "TaskRuns" t using ("ownerId","runId")
      where p."ownerId"=${starts.ownerId} and p."releaseId"=${starts.requestId}
        and (t.state is null or t.state<>'terminal' or t."hookState" in ('queued','running')
          or exists (select 1 from "TaskAttempts" a
            where a."ownerId"=p."ownerId" and a."runId"=p."runId" and a."finishedAt" is null))
    )`,
      // Partial restores can leave only the signed node result or a job
      // implementation. Such a record can veto removal, never authorize it.
      conflicting: sql<boolean>`exists (
        select 1 from "ResourceStarts" b
        left join "JobReleases" j on j."ownerId"=b."ownerId" and j."releaseId"=b."requestId"
        where b."serviceId"=${starts.serviceId} and b.workload='build'
          and ${starts.release} #>> '{provenance,receipt,image}' in (
            b.execution #>> '{publication,image}', j.implementation->>'image',
            case when b.release #>> '{provenance,outcome}'='published'
              then b.release #>> '{provenance,upload,image}' end)
          and b.release #>> '{provenance,receipt,image}' is distinct from
            ${starts.release} #>> '{provenance,receipt,image}'
      )`,
      uploading: sql<boolean>`exists (
      select 1 from "ResourceStarts" b
      where b."serviceId"=${starts.serviceId} and b.workload='build'
        and b.release #>> '{provenance,outcome}' is distinct from 'published'
        and (b.release #>> '{provenance,upload,image}' = ${starts.release} #>> '{provenance,receipt,image}'
          or (b.release #>> '{provenance,upload,image}' is null
            and b.release #>> '{provenance,outcome}' in ('publishing','unconfirmed')))
    )`,
      rollback: sql<boolean>`exists (
        select 1 from "ResourceStarts" r
        where r."serviceId"=${starts.serviceId}
          and r.release->>'replaces'=${starts.requestId}::text
      )`,
      inUse: sql<boolean>`exists (
      select 1 from "ResourceStarts" r
      where r."serviceId"=${starts.serviceId}
        and (r.release->>'id'=${starts.requestId}::text
          or r.release->>'image'=${starts.release} #>> '{provenance,receipt,image}')
        and (r.workload in ('frontend','backend')
          or r.state in ('queued','waiting','reserved','recovery'))
    )`,
    })
    .from(starts)
    .innerJoin(
      Projects,
      and(
        eq(Projects.id, starts.projectId),
        eq(Projects.userId, starts.ownerId),
        eq(Projects.productionEnvironmentId, starts.environmentId),
        eq(Projects.resourceStatus, "active"),
      ),
    )
    .innerJoin(
      ProjectServices,
      and(
        eq(ProjectServices.id, starts.serviceId),
        eq(ProjectServices.projectId, starts.projectId),
        eq(ProjectServices.createdBy, starts.ownerId),
        isNull(ProjectServices.retirement),
      ),
    )
    .leftJoin(nodes, eq(nodes.id, starts.nodeId))
    .where(
      and(
        eq(starts.workload, "build"),
        serviceId ? eq(starts.serviceId, serviceId) : undefined,
        sql`${starts.release} #>> '{provenance,receipt,image}' is not null`,
        sql`exists (select 1 from "ResourceStarts" b join "WorkloadNodes" n on n.id=b."nodeId"
        where b."serviceId"=${starts.serviceId} and b.workload='build' and n."ownerId"=${operatorId})`,
      ),
    )
    .orderBy(starts.requestId);
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const image = row.build.release!.provenance!.receipt!.image;
    const key = row.build.serviceId + ":" + image;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  function retentionReason(
    group: typeof rows,
    revision: string,
    cleanup: Cleanup | undefined,
  ) {
    if (
      group.every((row) => row.build.release?.imageCleanup?.state === "removed")
    )
      return "Removed";
    if (
      group.some(
        (row) => !isDeepStrictEqual(row.build.release?.imageCleanup, cleanup),
      ) ||
      (cleanup &&
        (cleanup.revision !== revision || cleanup.operatorId !== operatorId))
    ) {
      return "Review required";
    }
    if (
      group.some(
        (row) =>
          row.conflicting ||
          !row.node ||
          !verifiedPublication(row.build, row.node),
      )
    ) {
      return "Unverified publication";
    }
    if (group.some((row) => row.uploading)) return "Publication unresolved";
    if (group.some((row) => row.rollback)) return "Rollback version";
    if (group.some((row) => row.inUse)) return "In use";
    if (group.some((row) => row.pinned)) return "Pinned task run";
    if (group.some((row) => row.current)) return "Current job release";
    return null;
  }

  const items = [];
  for (const history of groups.values()) {
    const group = history.filter(
      (row) => row.build.release?.imageCleanup?.state !== "removed",
    );
    if (!group.length) group.push(...history);
    const first = group[0]!;
    const build = first.build;
    if (!group.every((row) => row.node?.ownerId === operatorId)) continue;
    const receipt = build.release!.provenance!.receipt!;
    const ids = group.map((row) => row.build.requestId);
    const revision = createHash("sha256")
      .update(
        JSON.stringify([operatorId, imagePartition(build), receipt.image, ids]),
      )
      .digest("hex");
    const cleanup = build.release?.imageCleanup;
    const retained = retentionReason(group, revision, cleanup);
    const selection = retained
      ? null
      : {
          revision,
          serviceId: build.serviceId,
          previous: cleanup?.attempt ?? null,
        };
    const checkOnly =
      cleanup?.state === "uncertain" || cleanup?.state === "pending";
    const reason =
      retained ??
      (checkOnly
        ? "Removal unconfirmed"
        : cleanup
          ? "Removal failed"
          : "Unreferenced");
    const bytes = group.reduce(
      (largest, row) =>
        Math.max(largest, row.build.release!.provenance!.receipt!.bytes),
      0,
    );
    items.push({
      build,
      ids,
      cleanup,
      view: {
        revision,
        project: first.project,
        service: first.service,
        image: receipt.image,
        bytes,
        reason,
        selection,
        checkOnly,
      },
    });
  }
  return items;
}

export const imageCleanup = Effect.fn("imageCleanup")(function* (
  operatorId: string,
) {
  if (!releasesEnabled || !config.enabled) return [];
  const items = yield* Effect.tryPromise({
    try: () => database.transaction((tx) => inventory(tx, operatorId)),
    catch: () => new CleanupUnavailable(),
  });
  return items.map((item) => item.view);
});

type Item = Awaited<ReturnType<typeof inventory>>[number];

// Use the same project lock as publication, pinning, dispatch and retirement.
// Lock the enrolled nodes before checking the signed evidence a second time.
async function selected(tx: Tx, operatorId: string, input: Selection) {
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(eq(ProjectServices.id, input.serviceId));
  if (!service) throw new CleanupUnavailable();
  await lockProject(tx, service.createdBy, service.projectId);
  await tx
    .select({ id: ProjectServices.id })
    .from(ProjectServices)
    .where(eq(ProjectServices.id, service.id))
    .for("update");
  await tx
    .select({ id: nodes.id })
    .from(nodes)
    .innerJoin(starts, eq(nodes.id, starts.nodeId))
    .where(and(eq(starts.serviceId, service.id), eq(starts.workload, "build")))
    .for("share");
  const items = await inventory(tx, operatorId, input.serviceId);
  const item = items.find(
    (candidate) => candidate.view.revision === input.revision,
  );
  if (!item?.view.selection || item.view.selection.previous !== input.previous)
    throw new CleanupUnavailable();
  return item;
}

async function save(tx: Tx, item: Item, cleanup: Cleanup) {
  const saved = await tx
    .update(starts)
    .set({
      release: sql`jsonb_set(${starts.release},'{imageCleanup}',${JSON.stringify(cleanup)}::jsonb)`,
    })
    .where(
      and(
        eq(starts.ownerId, item.build.ownerId),
        eq(starts.serviceId, item.build.serviceId),
        inArray(starts.requestId, item.ids),
      ),
    )
    .returning({ id: starts.requestId });
  if (saved.length !== item.ids.length) throw new CleanupUnavailable();
}

export const removeImage = Effect.fn("removeImage")(function* (
  operatorId: string,
  input: Selection,
) {
  if (!releasesEnabled || !config.enabled)
    return yield* new CleanupUnavailable();
  const registry = yield* RegistryCleaner;
  const clock = yield* Clock.Clock;
  const timestamp = () =>
    DateTime.formatIso(DateTime.makeUnsafe(clock.currentTimeMillisUnsafe()));
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const item = await database.transaction((tx) =>
        selected(tx, operatorId, input),
      );
      const target = {
        partition: imagePartition(item.build),
        image: item.view.image,
      };
      // Resolve the version before committing a deletion intent. A concurrent
      // publication or new reference invalidates the reviewed selection.
      const versionId =
        item.cleanup?.versionId ??
        (await registry.locate(target, bounded).catch(() => undefined));
      const attempt = randomUUID();
      const cleanup: Cleanup = {
        operatorId,
        attempt,
        revision: input.revision,
        versionId,
        state: versionId ? "pending" : "failed",
        updatedAt: timestamp(),
      };
      await database.transaction(async (tx) => {
        const current = await selected(tx, operatorId, input);
        await save(tx, current, cleanup);
      });
      if (!versionId) return;
      // Commit the fence before sending DELETE. A crash leaves a check-only
      // operation tied to this exact package version, never a fresh lookup.
      await database.transaction(async (tx) => {
        const current = await selected(tx, operatorId, {
          ...input,
          previous: attempt,
        });
        const state = await registry
          .remove(target, versionId, bounded, item.view.checkOnly)
          .catch(() => "uncertain" as const);
        await save(tx, current, {
          ...cleanup,
          state,
          updatedAt: timestamp(),
        });
      });
    },
    catch: () => new CleanupUnavailable(),
  });
});
