import "server-only";
import { isDeepStrictEqual } from "node:util";
import type { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  JobReleases as releases,
  ResourceStarts as starts,
  type ProjectServices,
} from "@repo/database/schema";
import { jobSettingsScope } from "./job-settings";
import { computeExhausted } from "./resource-starts";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;
type Scope = Pick<
  Start,
  "ownerId" | "projectId" | "environmentId" | "serviceId"
>;

export const releaseBuild = and(
  eq(releases.ownerId, starts.ownerId),
  eq(releases.releaseId, starts.requestId),
  eq(releases.serviceId, starts.serviceId),
);

export const held = sql<boolean>`${starts.release}->'compatibilityHold' is not null`;

export async function currentJobRelease(tx: Tx, scope: Scope) {
  const [row] = await tx
    .select({ release: releases, held })
    .from(releases)
    .innerJoin(starts, releaseBuild)
    .where(
      and(
        eq(releases.ownerId, scope.ownerId),
        eq(releases.serviceId, scope.serviceId),
        eq(starts.projectId, scope.projectId),
        eq(starts.environmentId, scope.environmentId),
        eq(starts.workload, "build"),
      ),
    )
    .orderBy(desc(releases.version))
    .limit(1);
  return row && { ...row.release, held: row.held };
}

// Called under the project, account and service locks. The broker can finish
// before cleanup or a newer push. Only the signed terminal observation can
// turn its staged task report into the next immutable service version.
export async function publishJobRelease(
  tx: Tx,
  build: Start,
  service: typeof ProjectServices.$inferSelect,
) {
  const { ownerId, requestId, serviceId, environmentId, release, execution } =
    build;
  const proof = release?.provenance;
  const source = service.source;
  if (
    !source ||
    build.workload !== "build" ||
    build.state !== "released" ||
    execution?.state !== "stopped" ||
    !execution.cleanupReceipt ||
    !execution.publication ||
    release?.id !== requestId ||
    !release.buildOnly ||
    !proof?.registration ||
    !proof.archive ||
    proof.outcome !== "published" ||
    !isDeepStrictEqual(proof.receipt, execution.publication) ||
    source.commit !== release.commit ||
    source.repoId !== release.repoId ||
    source.repository !== proof.repository ||
    source.resolvedBranch !== proof.branch ||
    source.rootDirectory !== proof.registration.rootDirectory
  )
    return;

  const [budget] = await tx
    .select({ exhausted: computeExhausted })
    .from(starts)
    .where(and(eq(starts.ownerId, ownerId), eq(starts.requestId, requestId)));
  if (!budget || budget.exhausted) return;
  const previous = await currentJobRelease(tx, build);
  await tx.insert(releases).values({
    ownerId,
    releaseId: requestId,
    serviceId,
    version: (previous?.version ?? 0) + 1,
    implementation: {
      repoId: release.repoId,
      installationId: release.installationId,
      repository: proof.repository,
      branch: proof.branch,
      commit: release.commit,
      sourceDigest: release.sourceDigest,
      archive: proof.archive,
      image: execution.publication.image,
      settingsScope: jobSettingsScope(
        service,
        environmentId,
        release.installationId,
        source,
      ),
      registration: proof.registration,
    },
  });
}
