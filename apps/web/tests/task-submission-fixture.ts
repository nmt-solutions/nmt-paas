import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { after } from "node:test";
import { Client } from "pg";
import activation from "../src/config/activation.json";
import releases from "../src/config/releases.json";
import evidence from "../src/config/hardware-evidence.json";
import { fixtureEvidence } from "../test/hardware-evidence";

const connectionString = process.env.AUTH_TEST_DATABASE_URL;
assert.ok(
  connectionString &&
    new URL(connectionString).searchParams
      .get("options")
      ?.startsWith("-c search_path=auth_test_"),
);
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  DEV_DATABASE_URL: connectionString,
  PROD_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
});

// Only this standalone disposable test process has synthetic approvals.
activation.publicWorkloads = true;
Object.assign(releases, {
  enabled: true,
  taskExecution: true,
  sourcePublicKey: "a".repeat(64),
  publisherPublicKey: "b".repeat(64),
  passed: ["P02", "P03", "P04", "P05", "P06", "P07", "P13", "P14", "P15"],
});
Object.assign(evidence, fixtureEvidence());
export const db = new Client({ connectionString });
await db.connect();
after(() => db.end());

export async function published(
  ownerId: string = randomUUID(),
  maxPayloadBytes = 256000,
  sibling?: { projectId: number; environmentId: string },
  timeoutSeconds = 900,
  retries: unknown = 0,
  hooks?: { onFailure?: unknown; onCancel?: unknown },
) {
  const environmentId = sibling?.environmentId ?? randomUUID();
  const serviceId = randomUUID();
  const releaseId = randomUUID();
  const projectId: number =
    sibling?.projectId ??
    (
      await db.query(
        `INSERT INTO "Projects" (name,"userId","createdBy","productionEnvironmentId")
     VALUES ('Shop',$1,$1,$2) RETURNING id`,
        [ownerId, environmentId],
      )
    ).rows[0].id;
  await db.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Free') ON CONFLICT DO NOTHING`,
    [ownerId],
  );
  await db.query(
    `INSERT INTO "GithubAppInstallations" ("userId","createdBy","installationId",state)
    VALUES ($1,$1,456,'completed')`,
    [ownerId],
  );
  const source = {
    repoId: 4567,
    repository: "studio/storefront",
    resolvedBranch: "main",
    branch: null,
    rootDirectory: ".",
    commit: "a".repeat(40),
  };
  const settingsScope = createHash("sha256")
    .update(
      JSON.stringify([
        ownerId,
        projectId,
        environmentId,
        serviceId,
        456,
        4567,
        "studio/storefront",
        "main",
        null,
        ".",
      ]),
    )
    .digest("hex");
  const saved = await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy",source)
     VALUES ($1,$2,'Reports','job',$3,$4) RETURNING source`,
    [serviceId, projectId, ownerId, source],
  );
  const sourceDigest = createHash("sha256")
    .update(JSON.stringify([saved.rows[0].source, null]))
    .digest("hex");
  const hardware = {
    catalogVersion: "2026-11-07.3",
    profileId: "free-256",
    cpuMillicores: 500,
    memoryBytes: 256000000,
    storageBytes: 256000000,
    milliCu: 500,
  };
  const receipt = {
    image: "sha256:" + "b".repeat(64),
    bytes: 256,
    unpacked: 512,
    signature: "fixture",
  };
  const release = {
    id: releaseId,
    buildOnly: true,
    repoId: source.repoId,
    commit: source.commit,
    installationId: 456,
    sourceDigest,
    provenance: { outcome: "published", archive: "c".repeat(64), receipt },
  };
  const execution = {
    state: "stopped",
    cleanupReceipt: "fixture",
    publication: receipt,
  };
  await db.query(
    `INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan,release,execution)
     VALUES ($1,$2,$3,$4,$5,'build',$6,'released',now(),'Free',$7,$8)`,
    [
      ownerId,
      releaseId,
      projectId,
      environmentId,
      serviceId,
      hardware,
      release,
      execution,
    ],
  );
  await db.query(
    `INSERT INTO "JobReleases" ("ownerId","releaseId","serviceId",version,implementation)
    VALUES ($1,$2,$3,1,$4)`,
    [
      ownerId,
      releaseId,
      serviceId,
      {
        settingsScope,
        sourceDigest,
        repoId: source.repoId,
        commit: source.commit,
        installationId: 456,
        image: "sha256:" + "b".repeat(64),
        archive: "c".repeat(64),
        repository: source.repository,
        branch: source.resolvedBranch,
        registration: {
          maxPayloadBytes,
          maxResultBytes: 1000000,
          maxCheckpointBytes: 64000,
          tasks: [
            {
              id: "greet",
              module: "tasks/greet.ts",
              exportName: "greet",
              hardware,
              serialization: "json",
              timeoutSeconds,
              retries,
              ...hooks,
            },
          ],
        },
      },
    ],
  );
  const target = { projectId, environmentId, serviceId };
  const input = {
    ...target,
    taskId: "greet",
    idempotencyKey: "invoice-1",
    payload: { name: "Asha" },
  };
  return { ownerId, target, input, settingsScope, releaseId };
}

// Model another completed build of the same source. The browser suite
// exercises the signed publisher and cleanup path before this transaction.
export async function stageJobRelease(
  job: Awaited<ReturnType<typeof published>>,
) {
  const { database } = await import("@repo/database");
  const { and, eq } = await import("@repo/database/drizzle-orm");
  const { ResourceStarts } = await import("@repo/database/schema");
  const { lockTaskService } = await import("../src/services/task-release-pins");
  const { publishJobRelease } = await import("../src/services/job-releases");
  const { ownerId, releaseId, target } = job;
  const requestId = randomUUID();
  await db.query(
    `INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId",
      "serviceId",workload,hardware,state,deadline,plan,release,execution)
    SELECT b."ownerId",$3,b."projectId",b."environmentId",b."serviceId",b.workload,
      b.hardware,b.state,now(),b.plan,
      jsonb_build_object('id',$3::uuid,'buildOnly',true,'repoId',4567,'installationId',456,
        'commit',b.release->'commit','sourceDigest',b.release->'sourceDigest',
        'provenance',b.release->'provenance' || jsonb_build_object(
          'repository','studio/storefront','branch','main',
          'registration',j.implementation->'registration' || '{"rootDirectory":"."}'::jsonb)),
      b.execution - 'executionId'
    FROM "ResourceStarts" b JOIN "JobReleases" j
      ON j."ownerId"=b."ownerId" AND j."releaseId"=b."requestId"
    WHERE b."ownerId"=$1 AND b."requestId"=$2`,
    [ownerId, releaseId, requestId],
  );
  return {
    requestId,
    publish(beforeCommit?: () => void) {
      return database.transaction(async (tx) => {
        const { service } = await lockTaskService(tx, { ownerId, ...target });
        const [build] = await tx
          .select()
          .from(ResourceStarts)
          .where(
            and(
              eq(ResourceStarts.ownerId, ownerId),
              eq(ResourceStarts.requestId, requestId),
            ),
          );
        assert.ok(build);
        await publishJobRelease(tx, build, service);
        beforeCommit?.();
      });
    },
  };
}

// Start with one published 256-byte image on Free. Retain two distinct
// images in other projects without allocating gigabytes of fixture data.
export async function leaveTaskStorage(
  ownerId: string,
  availableBytes: number,
) {
  const reserved = 2_000_000_000 - 256 - availableBytes;
  const first = Math.floor(reserved / 2);
  for (const [digit, bytes] of [
    ["c", first],
    ["d", reserved - first],
  ] as const) {
    const sibling = await published(ownerId);
    await db.query(
      `UPDATE "ResourceStarts" SET release=jsonb_set(release, '{provenance,receipt}', $2::jsonb)
      WHERE "requestId"=$1`,
      [sibling.releaseId, { image: "sha256:" + digit.repeat(64), bytes }],
    );
  }
}
