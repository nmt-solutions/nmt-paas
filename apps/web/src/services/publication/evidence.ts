import "server-only";
import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { publicationMessage } from "@repo/api-sdk/node-execution";
import type {
  ResourceStarts as starts,
  WorkloadNodes as nodes,
} from "@repo/database/schema";
import settings from "../../config/releases.json";
import { confirmedStopReport } from "../bounded-executions";

type Build = typeof starts.$inferSelect;
type Node = typeof nodes.$inferSelect;

// Both signatures must still describe the exact issued build, including
// its original selection, execution, partition, digest and measured sizes.
export function verifiedPublication(build: Build, node: Node) {
  try {
    return matchesPublication(build, node);
  } catch {
    // Damaged historical records cannot grant access or prevent review of
    // unrelated images.
    return false;
  }
}

function matchesPublication(build: Build, node: Node) {
  const release = build.release;
  const proof = release?.provenance;
  const receipt = proof?.receipt;
  if (
    !release ||
    release.id !== build.requestId ||
    release.image ||
    !proof?.archive ||
    !/^sha256:[a-f0-9]{64}$/.test(proof.archive) ||
    proof.outcome !== "published" ||
    !receipt ||
    (proof.upload &&
      (proof.upload.image !== receipt.image ||
        proof.upload.bytes !== receipt.bytes)) ||
    build.state !== "released" ||
    build.execution?.state !== "stopped" ||
    !isDeepStrictEqual(build.execution.publication, receipt) ||
    receipt.bytes > release.archiveLimit ||
    receipt.unpacked > release.unpackedLimit ||
    !node.enrolledAt ||
    node.revokedAt ||
    node.publicKey === settings.sourcePublicKey ||
    node.publicKey === settings.publisherPublicKey
  )
    return false;
  const report = confirmedStopReport(build, node);
  if (
    !report ||
    report.scope.action === "stop" ||
    report.observation.state !== "stopped" ||
    !isDeepStrictEqual(report.observation.publication, receipt)
  )
    return false;
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(settings.publisherPublicKey, "hex").toString("base64url"),
    },
  });
  return verify(
    null,
    Buffer.from(publicationMessage(report.scope, receipt)),
    key,
    Buffer.from(receipt.signature, "base64url"),
  );
}
