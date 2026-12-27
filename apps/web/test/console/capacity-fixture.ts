import { randomUUID } from "node:crypto";

import type { providers } from "./providers";

export async function seed(
  db: {
    query: (statement: string, values: unknown[]) => Promise<unknown>;
    exec: (statement: string) => Promise<unknown>;
  },
  host: Awaited<ReturnType<typeof providers>>,
  cpuMillicores = 3000,
) {
  host.identity.id = "user_capacity";
  const scope = {
    nodeId: randomUUID(),
    hostId: "1".repeat(64),
    ownerId: "user_operator",
    action: "enroll",
    challenge: randomUUID(),
  };
  // Three physical cores leave room for one 750m sandbox in the Free pool.
  host.workload.evidence.cpuMillicores = cpuMillicores;
  await db.query(
    `INSERT INTO "WorkloadNodes"
      (id, "hostId", "ownerId", name, "publicKey", "bundleDigest", revision, action,
       challenge, "startedAt", "finishedAt", "enrolledAt", receipt)
     VALUES ($1, $2, $3, 'Private', $4, repeat('3',64), 1, 'enroll', $5,
       now(), now(), now(), $6)`,
    [
      scope.nodeId,
      scope.hostId,
      scope.ownerId,
      host.workload.publicKey,
      scope.challenge,
      JSON.stringify(host.workload.sign(scope)),
    ],
  );
  await db.exec(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (501, 'Shop', 'user_capacity', 'user_capacity'),
           (502, 'Support', 'user_capacity', 'user_capacity');
    INSERT INTO "ProjectServices" ("projectId", name, kind, "createdBy")
    VALUES (501, 'Store', 'frontend', 'user_capacity'),
           (502, 'Help', 'frontend', 'user_capacity');
  `);

  // Long journeys can outlive the two-minute operator preflight.
  return async function refreshCapacity() {
    const check = { ...scope, action: "check", challenge: randomUUID() };
    const receipt = host.workload.sign(check);
    await db.query(
      `UPDATE "WorkloadNodes"
       SET action='check', challenge=$2, receipt=$3, revision=revision+1,
           "startedAt"=now(), "finishedAt"=now()
       WHERE id=$1 AND "revokedAt" IS NULL`,
      [scope.nodeId, check.challenge, JSON.stringify(receipt)],
    );
  };
}
