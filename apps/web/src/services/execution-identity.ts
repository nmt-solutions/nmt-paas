import "server-only";
import { createHash } from "node:crypto";
import type {
  Execution,
  ResourceStarts,
  SourceRelease,
} from "@repo/database/schema";

type Start = typeof ResourceStarts.$inferSelect;

export function releasePayload(release: SourceRelease) {
  return {
    id: release.id,
    repoId: release.repoId,
    commit: release.commit,
    sourceDigest: release.sourceDigest,
    archiveLimit: release.archiveLimit,
    unpackedLimit: release.unpackedLimit,
    ...(release.image ? { image: release.image } : {}),
    ...(release.port !== undefined ? { port: release.port } : {}),
    ...(release.slot ? { slot: release.slot } : {}),
  };
}

// Match the stable portion of the node journal, including the exact image,
// volume and original rate. Never derive a fresh identity from a retry.
export function executionIdentity(request: Start, run: Execution) {
  const scope = [
    request.ownerId,
    request.projectId,
    request.environmentId,
    request.serviceId,
    request.requestId,
    request.workload,
    request.nodeId,
    request.plan,
    request.hardware,
    request.allocation,
    request.release ? releasePayload(request.release) : null,
    run.executionId,
    run.generation,
    run.volumeId,
    run.issuedAt,
    run.expiresAt,
  ];
  if (run.postgres) {
    const { version, image, initialize, protectedBytes } = run.postgres;
    scope.push(version, image, String(initialize), protectedBytes);
  }
  if (run.postgresCredentialVolume) scope.push(run.postgresCredentialVolume);
  if (run.postgresOrigin) {
    const {
      sourceRequestId,
      sourceExecutionId,
      sourceVolumeId,
      selection,
      systemId,
    } = run.postgresOrigin;
    scope.push(
      sourceRequestId,
      sourceExecutionId,
      sourceVolumeId,
      selection.submissionId,
      selection.digest,
      systemId,
    );
    if (selection.upgrade) {
      const { from, to } = selection.upgrade;
      scope.push(from.version, from.image, to.version, to.image);
    }
  }
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex");
}

export function matchesAssignment(request: Start, run: Execution) {
  return (
    (!run.issuedNodeId || run.issuedNodeId === request.nodeId) &&
    run.issuedIdentity === executionIdentity(request, run)
  );
}
