import "server-only";
import { createHmac } from "node:crypto";
import { Client, Pool } from "pg";
import { databaseFor } from "@repo/database/access-layer/connection";
import {
  clusterIdentitySql,
  storageIdentity,
} from "@repo/database/access-layer/cluster-identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const epoch = Schema.String.check(Schema.isUUID());
const recoveryRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("enroll") }),
  Schema.Struct({ action: Schema.Literal("clear-node"), epoch, nodeId: epoch }),
  Schema.Struct({
    action: Schema.Literals(["fence", "seal", "reconcile", "resume"]),
    epoch,
  }),
]);

export class RecoveryUnavailable extends Schema.TaggedError<RecoveryUnavailable>()(
  "RecoveryUnavailable",
  {},
) {}

const root = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/i));
const keys = Schema.Struct({
  CONTROL_RECOVERY_KEY: root,
  SERVICE_SECRET_KEY: root,
  ENV_ENCRYPTION_KEY: root,
});

const proveCustody = Effect.fn("proveCustody")(function* () {
  const values = yield* Schema.decodeUnknownEffect(keys)(process.env).pipe(
    Effect.mapError(() => new RecoveryUnavailable()),
  );
  if (
    new Set(Object.values(values).map((value) => value.toLowerCase())).size !==
    3
  )
    return yield* new RecoveryUnavailable();
  return createHmac("sha256", Buffer.from(values.CONTROL_RECOVERY_KEY, "hex"))
    .update("nmt-management-v1")
    .update(Buffer.from(values.ENV_ENCRYPTION_KEY, "hex"))
    .update(Buffer.from(values.SERVICE_SECRET_KEY, "hex"))
    .digest("hex");
});

function store<A>(operation: () => Promise<A>) {
  return Effect.tryPromise({
    try: operation,
    catch: () => new RecoveryUnavailable(),
  });
}

function connection(connectionString: string) {
  return Effect.acquireRelease(
    store(async () => {
      const client = new Client({
        connectionString,
        connectionTimeoutMillis: 5000,
        statement_timeout: 30000,
      });
      client.on("error", () => {
        /* Subsequent operations fail closed. */
      });
      await client.connect();
      return client;
    }),
    (client) => Effect.promise(() => client.end().catch(() => undefined)),
  );
}

async function reconcile(
  db: Client,
  target: string,
  next: string,
  previous: string,
  checkpoint: string,
) {
  await db.query("BEGIN");
  const {
    rows: [binding],
  } = await db.query<{ epoch: string; checkpoint: string | null }>(
    `SELECT epoch,checkpoint FROM "ControlPlane" WHERE ${clusterIdentitySql}=$1
     AND db=current_database() FOR UPDATE`,
    [target],
  );
  if (binding?.epoch === next && !binding.checkpoint) {
    await db.query("COMMIT");
    return;
  }
  if (binding?.epoch !== previous || binding.checkpoint !== checkpoint)
    throw new RecoveryUnavailable();
  await db.query(`
    UPDATE "ServiceClientCredentials" SET "revokedAt"=clock_timestamp() WHERE "revokedAt" IS NULL;
    DELETE FROM "TaskTriggerCredentials";
    DELETE FROM "ArtifactGrants";
    UPDATE "GithubAppInstallations" SET "connectionStateHash"=NULL,"connectionStateExpiresAt"=NULL
      WHERE "connectionStateHash" IS NOT NULL;

    -- Legacy BullMQ jobs carry only a deployment ID. Close the original
    -- authority even for generation zero. Keep the owner and replay record.
    UPDATE "DeploymentDispatches" SET state='rejected',lease=NULL,"leaseUntil"=NULL,
      "updatedAt"=clock_timestamp() WHERE state='pending' OR lease IS NOT NULL;
    UPDATE "Deployments" SET "executionComplete"=true,"controlFenced"=true WHERE NOT "controlFenced";

    -- Retain the original assignment, billing interval, storage identity
    -- and generation for signed cleanup. Supersede every in-flight reply.
    UPDATE "ResourceStarts" SET execution =
      (execution - 'heartbeatAt' - 'taskVerifier' - 'buildGrant') ||
      jsonb_build_object('operationId',gen_random_uuid(),
        'sequence', (execution->>'sequence')::bigint+1,
        'pending',false,'state','unknown','stopRequested',true,
        'postgresReady',false) ||
      CASE WHEN execution ? 'taskGrant' AND execution->>'taskOutcome' IS NULL
        THEN '{"taskOutcome":"interrupted"}'::jsonb ELSE '{}'::jsonb END
      WHERE state='recovery' AND execution IS NOT NULL;
    UPDATE "WorkloadNodes" n SET revision=revision+1,
      "drainingAt"=CASE WHEN "enrolledAt" IS NOT NULL THEN coalesce("drainingAt",clock_timestamp()) END,
      receipt=NULL,action=NULL,challenge=NULL,"startedAt"=NULL,"finishedAt"=NULL
      WHERE "revokedAt" IS NULL AND NOT EXISTS
        (SELECT FROM "WorkerRetirements" r WHERE r."nodeId"=n.id);
    UPDATE "PoolMachines" SET quarantined=true WHERE NOT quarantined;
    UPDATE "ProvisioningPools" SET enabled=false,revision=revision+1,"updatedAt"=clock_timestamp()
      WHERE enabled;
    UPDATE "ProvisioningOperations" SET attempt=attempt+1,"checkingAt"=NULL
      WHERE state='uncertain' AND "checkingAt" IS NOT NULL;
    UPDATE "WorkerRetirements" SET attempt=attempt+1,"checkingAt"=NULL
      WHERE stage<>'released' AND "checkingAt" IS NOT NULL;

    -- A restored mandate is not fresh authority to cancel, refund, renew
    -- or grant provisional cover. Keep consumption and confirmed grants.
    UPDATE "RenewalIntents" SET state='review',revision=revision+1,"checkAt"=NULL
      WHERE state NOT IN ('cancelled','review');
    UPDATE "RenewalCharges" SET state='review',revision=revision+1,"checkAt"=NULL
      WHERE state IN ('checking','waiting','refunding') OR (state='captured' AND "checkAt" IS NOT NULL);

    -- Redis can still contain a delivery for the old attempt. The task
    -- worker reconstructs missing intents from pinned runs and checks the
    -- retry and checkpoint clocks before assigning a fresh notification.
    DELETE FROM "TaskRunOutbox";

    -- A refund may also have happened while webhooks were down.
    UPDATE "PaymentOrders" SET "checkAt"=clock_timestamp() WHERE state='granted';
  `);
  await db.query(
    `INSERT INTO "ControlNodeHolds" ("nodeId",epoch,revision)
    SELECT n.id,$1,n.revision FROM "WorkloadNodes" n
    WHERE n."revokedAt" IS NULL AND NOT EXISTS
      (SELECT FROM "WorkerRetirements" r WHERE r."nodeId"=n.id)
    ON CONFLICT ("nodeId") DO UPDATE SET epoch=excluded.epoch,revision=excluded.revision`,
    [next],
  );
  await db.query(
    `UPDATE "ControlPlane" SET epoch=$1,cluster=$2,checkpoint=NULL,activation=NULL,
    "recoveredAt"=NULL`,
    [next, target],
  );
  await db.query("COMMIT");
}

// Use the existing authenticated receipt and capture checks against the
// isolated target. No create, refund, subscription or email API is called.
// No PostgreSQL payment lock spans a provider read.
const reconcileDeliveries = Effect.fn("reconcileDeliveries")(function* (
  db: Client,
  connectionString: string,
  next: string,
) {
  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Pool({
          connectionString,
          max: 2,
          connectionTimeoutMillis: 5000,
          onConnect: async (client) => {
            const verified = await client.query(
              `SELECT 1 FROM "ControlPlane"
        WHERE epoch=$1 AND cluster=${clusterIdentitySql} AND db=current_database()
        AND "recoveredAt" IS NULL`,
              [next],
            );
            if (verified.rowCount !== 1) throw new RecoveryUnavailable();
          },
        }),
    ),
    (pool) => Effect.promise(() => pool.end()),
  );
  const target = databaseFor(pool);
  const notices = yield* store(() =>
    db.query<{ id: string }>(`SELECT id FROM "OwnerNotices"
    WHERE status IN ('sending','unknown') ORDER BY sequence LIMIT 32`),
  );
  if (notices.rowCount) {
    const { reconcileReceipts } = yield* store(() => import("./notice-events"));
    const { sql } = yield* store(() => import("@repo/database/drizzle-orm"));
    // A signed webhook can arrive before the sender records success.
    // With no matching receipt the send remains held, even on retry.
    yield* store(() =>
      target.transaction(async (tx) => {
        for (const { id } of notices.rows) {
          if (!(await reconcileReceipts(tx, id))) {
            await tx.execute(sql`UPDATE "OwnerNotices" SET status='review',"dueAt"=NULL,"leaseId"=NULL
            WHERE id=${id} AND status IN ('sending','unknown')`);
          }
        }
      }),
    );
  }
  const { checkPayment } = yield* store(() => import("./payments"));
  const batch = yield* store(() =>
    db.query<{ quoteId: string; ownerId: string }>(
      `SELECT o."quoteId",q."ownerId" FROM "PaymentOrders" o JOIN "AccountQuotes" q USING ("quoteId")
     WHERE o.state IN ('pending','failed','unknown','authorized')
       OR (o.state IN ('granted','expired') AND o."checkAt" IS NOT NULL)
     ORDER BY o."quoteId" LIMIT 32`,
    ),
  );
  for (const { ownerId, quoteId } of batch.rows) {
    const state = yield* checkPayment(ownerId, quoteId, undefined, target).pipe(
      Effect.catch(() => Effect.succeed("review")),
    );
    if (!["granted", "refunded", "disputed", "expired"].includes(state)) {
      yield* store(() =>
        db.query(
          `UPDATE "PaymentOrders" SET state='review',"checkAt"=NULL
        WHERE "quoteId"=$1 AND state NOT IN ('refunded','disputed')`,
          [quoteId],
        ),
      );
    }
  }
  const result = yield* store(() =>
    db.query(
      `UPDATE "ControlPlane" SET "recoveredAt"=coalesce("recoveredAt",clock_timestamp())
    WHERE epoch=$1 AND NOT EXISTS (SELECT FROM "OwnerNotices" WHERE status IN ('sending','unknown'))
      AND NOT EXISTS (SELECT FROM "PaymentOrders"
      WHERE state IN ('pending','failed','unknown','authorized')
        OR (state IN ('granted','expired') AND "checkAt" IS NOT NULL))`,
      [next],
    ),
  );
  return result.rowCount === 1;
});

async function clearNode(
  authority: Client,
  db: Client,
  generation: string,
  nodeId: string,
  activation: string,
) {
  const {
    rows: [review],
  } = await authority.query<{
    hostId: string;
    bundleDigest: string;
    publicKey: string;
    revision: number;
  }>(
    `SELECT "hostId","bundleDigest","publicKey",revision FROM "NodeRecoveryReviews"
    WHERE epoch=$1 AND "nodeId"=$2 FOR SHARE`,
    [generation, nodeId],
  );
  if (!review) throw new RecoveryUnavailable();

  // A clearance only unlocks the normal verified Resume and Check actions.
  // Neither the reviewer nor the coordinator can clear a disk/guest hold.
  const result = await db.query(
    `DELETE FROM "ControlNodeHolds" h USING "WorkloadNodes" n,"ControlPlane" c
    WHERE c.cluster=${clusterIdentitySql} AND c.db=current_database()
      AND c.activation=$7 AND c.epoch=h.epoch AND h.epoch=$1 AND n.id=h."nodeId" AND n.id=$2
      AND n.revision=h.revision AND h.revision=$3 AND n."hostId"=$4 AND n."publicKey"=$5
      AND n."bundleDigest"=$6 AND n."revokedAt" IS NULL AND n.receipt IS NULL
      AND (n."drainingAt" IS NOT NULL OR n."enrolledAt" IS NULL)
      AND NOT EXISTS (SELECT FROM "WorkerRetirements" WHERE "nodeId"=n.id)
      AND NOT EXISTS (SELECT FROM "ResourceStarts" s WHERE s.state IN ('reserved','recovery')
        AND (s."nodeId"=n.id OR s.execution->>'issuedNodeId'=n.id::text))`,
    [
      generation,
      nodeId,
      review.revision,
      review.hostId,
      review.publicKey,
      review.bundleDigest,
      activation,
    ],
  );
  if (result.rowCount !== 1) throw new RecoveryUnavailable();
}

type Settings = { database: string; authority: string };
type Incident = {
  previous: string;
  phase: "active" | "fenced" | "sealed";
  checkpoint: string | null;
  activation: string;
};

async function systemId(client: Client) {
  const {
    rows: [control],
  } = await client.query<{ id: string; cluster: string }>(
    `SELECT system_identifier::text AS id, ${clusterIdentitySql} AS cluster FROM pg_control_system()`,
  );
  if (!control?.cluster) throw new RecoveryUnavailable();
  return control;
}

async function enroll(authority: Client, db: Client, proof: string) {
  // The connection URLs alone cannot establish independent storage.
  const witness = await systemId(authority);
  const management = await systemId(db);
  if (
    witness.id === management.id ||
    storageIdentity(witness.cluster) === storageIdentity(management.cluster)
  )
    throw new RecoveryUnavailable();
  const {
    rows: [binding],
  } = await db.query<{ epoch: string; activation: string }>(
    `UPDATE "ControlPlane" SET epoch=coalesce(epoch,gen_random_uuid())
      WHERE cluster<>'' AND cluster=${clusterIdentitySql} AND db=current_database()
        AND checkpoint IS NULL AND "recoveredAt" IS NULL AND activation IS NOT NULL
        AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
            AND backend_type='client backend' AND pid<>pg_backend_pid())
      RETURNING epoch,activation`,
  );
  if (!binding) throw new RecoveryUnavailable();
  const allowed = await authority.query(
    `INSERT INTO "ControlAuthority" (epoch,phase,"rootProof",activation) VALUES ($1,'active',$2,$3)
     ON CONFLICT(singleton) DO UPDATE SET epoch=excluded.epoch
       WHERE "ControlAuthority".epoch=excluded.epoch AND "ControlAuthority".phase='active' AND "ControlAuthority"."rootProof"=$2
       AND "ControlAuthority".activation=$3`,
    [binding.epoch, proof, binding.activation],
  );
  if (allowed.rowCount !== 1) throw new RecoveryUnavailable();
  return { epoch: binding.epoch };
}

// No connection to the damaged management database is necessary to fence.
async function fence(authority: Client, previous: string) {
  const result = await authority.query<{ epoch: string }>(
    `UPDATE "ControlAuthority" SET previous=epoch,epoch=gen_random_uuid(),
       phase='fenced',checkpoint=NULL,"changedAt"=clock_timestamp()
       WHERE epoch=$1 AND phase='active' RETURNING epoch`,
    [previous],
  );
  if (result.rows[0]) return result.rows[0];
  // The custodian may have lost the first response after commit.
  const {
    rows: [incident],
  } = await authority.query<{ epoch: string }>(
    `SELECT epoch FROM "ControlAuthority" WHERE previous=$1 AND phase='fenced'`,
    [previous],
  );
  if (!incident) throw new RecoveryUnavailable();
  return incident;
}

async function seal(authority: Client, db: Client, current: Incident) {
  if (current.phase === "sealed") return;
  if (current.phase !== "fenced") throw new RecoveryUnavailable();
  // Stamp only the independently verified final WAL survivor. This
  // marker cannot be present in a backup taken before the fence.
  const {
    rows: [marker],
  } = await db.query<{ checkpoint: string }>(
    `UPDATE "ControlPlane" SET checkpoint=coalesce(checkpoint,gen_random_uuid())
      WHERE epoch=$1 AND activation=$2 AND cluster=${clusterIdentitySql} AND db=current_database()
        AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
          AND backend_type='client backend' AND pid<>pg_backend_pid())
      RETURNING checkpoint`,
    [current.previous, current.activation],
  );
  if (!marker) throw new RecoveryUnavailable();
  await authority.query(
    `UPDATE "ControlAuthority" SET phase='sealed',
    checkpoint=$1,"changedAt"=clock_timestamp()`,
    [marker.checkpoint],
  );
}

async function resume(
  authority: Client,
  db: Client,
  next: string,
  current: Incident,
) {
  if (!current.checkpoint) throw new RecoveryUnavailable();
  // Only this target gets the activation receipt. A second, even fully
  // reconciled copy must stay isolated after the first resumes.
  const {
    rows: [verified],
  } = await db.query<{ activation: string }>(
    `UPDATE "ControlPlane" SET activation=coalesce(activation,gen_random_uuid())
       WHERE epoch=$1 AND cluster=$2 AND db=current_database()
        AND cluster=${clusterIdentitySql} AND "recoveredAt" IS NOT NULL AND checkpoint IS NULL
        AND ($3='sealed' OR activation=$4) RETURNING activation`,
    [next, "nmt-" + next, current.phase, current.activation],
  );
  if (!verified) throw new RecoveryUnavailable();
  await authority.query(
    `UPDATE "ControlAuthority" SET phase='active',
    activation=$1,"changedAt"=clock_timestamp() WHERE phase='sealed'`,
    [verified.activation],
  );
}

const applyStep = Effect.fn("applyRecoveryStep")(function* (
  authority: Client,
  settings: Settings,
  request: typeof recoveryRequest.Type,
) {
  if (request.action === "fence")
    return yield* store(() => fence(authority, request.epoch));

  const proof = yield* proveCustody();
  const db = yield* connection(settings.database);
  if (request.action === "enroll")
    return yield* store(() => enroll(authority, db, proof));

  const next = request.epoch;
  const {
    rows: [current],
  } = yield* store(() =>
    authority.query<Incident>(
      `SELECT previous,phase,checkpoint,activation FROM "ControlAuthority"
      WHERE epoch=$1 AND "rootProof"=$2 AND previous IS NOT NULL FOR UPDATE`,
      [next, proof],
    ),
  );
  if (!current) return yield* new RecoveryUnavailable();

  switch (request.action) {
    case "clear-node":
      if (current.phase !== "active") return yield* new RecoveryUnavailable();
      yield* store(() =>
        clearNode(authority, db, next, request.nodeId, current.activation),
      );
      break;
    case "seal":
      yield* store(() => seal(authority, db, current));
      break;
    case "reconcile": {
      const checkpoint = current.checkpoint;
      if (!checkpoint || current.phase !== "sealed")
        return yield* new RecoveryUnavailable();
      yield* store(() =>
        reconcile(db, "nmt-" + next, next, current.previous, checkpoint),
      );
      const ready = yield* reconcileDeliveries(db, settings.database, next);
      if (!ready) return { epoch: next, remaining: true };
      break;
    }
    case "resume":
      yield* store(() => resume(authority, db, next, current));
  }
  return { epoch: next };
});

export const recoverControlPlane = Effect.fn("recoverControlPlane")(function* (
  settings: Settings,
  input: unknown,
) {
  const request = yield* Schema.decodeUnknownEffect(recoveryRequest)(input, {
    onExcessProperty: "error",
  }).pipe(Effect.mapError(() => new RecoveryUnavailable()));
  const authority = yield* connection(settings.authority);
  yield* store(() => authority.query("BEGIN"));
  // Serialize custodians. Closing the scoped session rolls back any
  // uncommitted phase change, including on cancellation or a lost reply.
  yield* store(() => authority.query("SELECT pg_advisory_xact_lock(7115,1)"));
  const result = yield* applyStep(authority, settings, request);
  yield* store(() => authority.query("COMMIT"));
  return result;
}, Effect.scoped);
