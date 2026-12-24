import "server-only";
import type { database } from "@repo/database";
import { and, desc, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  JobReleases,
  ProjectServices as services,
  ResourceStarts as starts,
} from "@repo/database/schema";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Service = typeof services.$inferSelect;

// One backend slot per project. Keep the service ID in the declaration so
// retiring a backend cannot silently link a different service in that slot.
export async function jobApi(tx: Tx, job: Service, environmentId: string) {
  if (job.kind !== "job") return null;
  const [backend] = await tx
    .select({ id: services.id, name: services.name })
    .from(services)
    .where(
      and(
        eq(services.projectId, job.projectId),
        eq(services.createdBy, job.createdBy),
        eq(services.kind, "backend"),
        isNull(services.retirement),
      ),
    )
    .for("share");
  if (!backend) return null;

  // The first ready observation admits traffic. A stopped service retains
  // its last production release, even when a later build failed.
  const [current] = await tx
    .select({ release: starts.release })
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, job.createdBy),
        eq(starts.projectId, job.projectId),
        eq(starts.environmentId, environmentId),
        eq(starts.serviceId, backend.id),
        eq(starts.workload, "backend"),
        sql`${starts.execution}->>'production' in ('serving', 'verifying')`,
      ),
    )
    .orderBy(desc(sql`(${starts.execution}->>'generation')::bigint`))
    .limit(1);
  const saved = job.jobApi;
  const matches =
    saved?.backendId === backend.id && saved.environmentId === environmentId;
  return {
    name: backend.name,
    commit: current?.release?.commit,
    linked: matches && saved.linked,
    target: {
      projectId: job.projectId,
      serviceId: job.id,
      environmentId,
      backendId: backend.id,
      releaseId: current?.release?.id ?? null,
      revision: matches ? saved.revision : null,
    },
  };
}

// Snapshot only published versions. A cancelled build or failed publication
// cannot acquire a dependency or receive review mail.
export async function bindJobApi(
  tx: Tx,
  job: Service,
  api: NonNullable<Awaited<ReturnType<typeof jobApi>>>,
  releaseId?: string,
) {
  const target = api.target;
  const current = sql`coalesce(${starts.release}->'apiDependencies', '{}'::jsonb)`;
  const binding = sql`jsonb_build_object(${target.backendId}::text, ${target.releaseId}::uuid)`;
  const dependencies = api.linked
    ? sql`${current} || ${binding}`
    : sql`${current} - ${target.backendId}::text`;
  const updated = sql`jsonb_set(${starts.release}, '{apiDependencies}', ${dependencies})`;
  // Adding a dependency changes what an existing review must cover.
  // Unlinking must never erase a pending review or its evidence.
  const hold = sql`${starts.release}->'compatibilityHold'`;
  const withReview = sql`case when ${hold} is null then ${updated}
    else jsonb_set(${updated}, '{compatibilityHold}', ${hold} || jsonb_build_object(
      'id', gen_random_uuid(),
      'dependencies', coalesce(${hold}->'dependencies', '{}'::jsonb) || ${binding}
    )) end`;
  await tx
    .update(starts)
    .set({
      release: api.linked ? withReview : updated,
    })
    .from(JobReleases)
    .where(
      and(
        eq(starts.ownerId, job.createdBy),
        eq(starts.projectId, job.projectId),
        eq(starts.environmentId, target.environmentId),
        eq(starts.serviceId, job.id),
        eq(starts.state, "released"),
        eq(starts.workload, "build"),
        eq(JobReleases.ownerId, starts.ownerId),
        eq(JobReleases.serviceId, starts.serviceId),
        eq(JobReleases.releaseId, starts.requestId),
        releaseId ? eq(starts.requestId, releaseId) : undefined,
      ),
    );
}
