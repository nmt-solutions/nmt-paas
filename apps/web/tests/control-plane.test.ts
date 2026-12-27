import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "pg";
import * as Effect from "effect/Effect";
import { razorpayFixture } from "../test/console/razorpay";
import {
  managementPostgres,
  toolEnvironment,
} from "../test/management-postgres";

test("an independent fence denies a warm worker and a restarted console before restoring anything", async () => {
  await using pg = await managementPostgres();
  const settings = { database: pg.source.url, authority: pg.authority.url };
  Object.assign(process.env, {
    DEV_DATABASE_URL: settings.database,
    PROD_DATABASE_URL: settings.database,
    CONTROL_AUTHORITY_DATABASE_URL: pg.reader,
    BASE_DOMAIN: "fixture.invalid",
  });
  const recoveryKey = randomBytes(32).toString("hex");
  process.env.CONTROL_RECOVERY_KEY = recoveryKey;
  process.env.SERVICE_SECRET_KEY = randomBytes(32).toString("hex");
  process.env.ENV_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  const provider = await razorpayFixture();
  Object.assign(process.env, provider.env);
  const { BillingSettings, accountQuotes } =
    await import("../src/services/account-quotes");
  const { accountPlan } = await import("../src/services/account");
  const { beginCheckout, checkPayment } =
    await import("../src/services/payments");
  const execute = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.runPromise(
      work.pipe(Effect.provideService(BillingSettings, provider.settings)),
    );
  const { recoverControlPlane } =
    await import("../src/services/control-plane-recovery");
  const run = (input: unknown) => execute(recoverControlPlane(settings, input));
  const { epoch } = await run({ action: "enroll" });
  await pg.snapshot(true);
  const { database } = await import("@repo/database");
  const { sql } = await import("@repo/database/drizzle-orm");
  const read = () => database.execute(sql`select 1`);
  await read();
  // Accepted after the base backup. The final WAL is essential.
  let returnedPayment;
  for (const principal of ["charged", "uncertain", "refunded"]) {
    await execute(accountPlan(principal));
    const { offers } = await execute(accountQuotes(principal));
    const extension = offers.find((offer) => offer.label === "100 CU-hours");
    assert.ok(extension);
    const { quote } = await execute(accountQuotes(principal, extension));
    await execute(beginCheckout(principal, quote!.id));
    if (principal === "refunded") {
      returnedPayment = provider.capture(provider.orders[2]!);
      assert.equal(
        await execute(checkPayment(principal, quote!.id)),
        "granted",
      );
    }
  }
  const writer = await pg.source.connect();
  await writer.query(`INSERT INTO "Projects" (id,name,"userId","createdBy") VALUES (81,'Atlas','owner','owner');
    INSERT INTO "Apps" (id,"appName","projectId","gitProvider","repoId","createdBy") VALUES(18,'web',81,'github',1,'owner');
    INSERT INTO "Deployments" (id, "appId","repoId",branch,commit,env,"userId","createdBy")
    VALUES (72,18,1,'main','abcde','production','owner','owner');
    INSERT INTO "DeploymentDispatches" ("deploymentId","userId","submissionId","requestHash",lease,"leaseUntil")
    VALUES (72,'owner',gen_random_uuid(),repeat('a',64),gen_random_uuid(),now()+interval '1 day');
    INSERT INTO "ServiceClientCredentials" ("projectId","serviceId","ownerId",environment,operation,verifier,"expiresAt")
    VALUES (81,18,'owner','production','status',repeat('a',64),now()+interval '1 day')`);
  await writer.query(`INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ('owner','Free');
    INSERT INTO "ProjectServices" ("projectId",kind,name,"createdBy") VALUES (81,'database','Records','owner');
    INSERT INTO "WorkloadNodes" ("ownerId","hostId","publicKey","bundleDigest",name,"enrolledAt",challenge,action,receipt)
    VALUES ('operator',repeat('b',64),'key',repeat('a',64),'Node',now(),gen_random_uuid(),'check','{}');
    INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId","serviceId",workload,hardware,state,deadline,plan,"nodeId","nodeRevision",allocation,execution)
    SELECT 'owner',gen_random_uuid(),p.id,p."productionEnvironmentId",s.id,'database','{}','recovery',now()+interval '1 hour','Free',n.id,1,'{}',
     jsonb_build_object('state','running','generation',3,'executionId',gen_random_uuid(),'sequence',17,
       'operationId',gen_random_uuid(),'pending',true,'postgresReady',true,'volumeId',gen_random_uuid())
      FROM "Projects" p JOIN "ProjectServices" s ON p.id=s."projectId" CROSS JOIN "WorkloadNodes" n;
    INSERT INTO "OwnerNotices" ("ownerId",event,allowance,status,"leaseId","firstAttemptAt","recipientDigest","messageDigest")
      VALUES ('owner','exhausted','month','sending',gen_random_uuid(),now(),repeat('a',64),repeat('b',64));`);
  await writer.query(`UPDATE "Deployments" SET cleanup='{"status":"pending","artifacts":[]}' WHERE id=72;
     INSERT INTO "DeploymentPublications" ("deploymentId","imageId","imageName") VALUES (72,'fixture','local')`);
  await writer.query(`WITH sending AS (
      INSERT INTO "OwnerNotices" ("ownerId",event,allowance,status,"leaseId","firstAttemptAt","recipientDigest","messageDigest")
      VALUES ('delivered','exhausted','month','sending',gen_random_uuid(),now(),repeat('c',64),repeat('d',64))
      RETURNING id
    ) INSERT INTO "NoticeInbox" ("eventId",digest,"noticeId","providerId",event,"occurredAt")
      SELECT 'receipt',repeat('e',64),id,gen_random_uuid(),'email.delivered',now() FROM sending`);
  const {
    rows: [idle],
  } =
    await writer.query(`INSERT INTO "WorkloadNodes" ("ownerId","hostId","publicKey","bundleDigest",name,"enrolledAt")
    VALUES ('operator',repeat('d',64),'idle-key',repeat('a',64),'Spare',now()) RETURNING id`);
  // Interrupt after one bounded reconciliation batch. There must still
  // be no worker authority even though billing has committed.
  await writer.query(`INSERT INTO "OwnerNotices"
    ("ownerId",event,allowance,status,"firstAttemptAt","recipientDigest","messageDigest")
    SELECT 'batch','exhausted',i::text,'unknown',now(),repeat('c',64),repeat('d',64)
    FROM generate_series(1,31) AS i`);
  await writer.end();
  const { controlPool } =
    await import("@repo/database/access-layer/control-plane");
  const managementReplica = await pg.standby(pg.source);
  const staleManagement = controlPool({
    connectionString: managementReplica.reader,
  });
  try {
    await assert.rejects(
      staleManagement.query("select 1"),
      /Control plane unavailable/,
    );
  } finally {
    await staleManagement.end();
    await managementReplica.stop();
  }

  const replica = await pg.standby(pg.authority);
  const [incident, competing] = await Promise.all([
    run({ action: "fence", epoch }),
    run({ action: "fence", epoch }),
  ]);
  assert.deepEqual(incident, competing);
  assert.notEqual(incident.epoch, epoch);
  await assert.rejects(async () => await read());
  await database.$client.end();

  // Even a valid read-only connection can report stale authorization.
  const reader = new Client({ connectionString: replica.reader });
  await reader.connect();
  try {
    const stale = await reader.query(
      'SELECT pg_is_in_recovery() AS standby, epoch, phase FROM "ControlAuthority"',
    );
    assert.deepEqual(stale.rows, [{ standby: true, epoch, phase: "active" }]);
  } finally {
    await reader.end();
  }
  process.env.CONTROL_AUTHORITY_DATABASE_URL = replica.reader;
  const misdirected = controlPool({ connectionString: settings.database });
  try {
    await assert.rejects(
      misdirected.query("select 1"),
      /Control plane unavailable/,
    );
  } finally {
    process.env.CONTROL_AUTHORITY_DATABASE_URL = pg.reader;
    await misdirected.end();
    await replica.stop();
  }

  const restarted = controlPool({ connectionString: settings.database });
  try {
    await assert.rejects(restarted.query("select 1"));
    assert.deepEqual(await run({ action: "fence", epoch }), incident);
  } finally {
    await restarted.end();
  }
  await run({ action: "seal", ...incident });
  await assert.rejects(run({ action: "reconcile", ...incident }));
  provider.capture(provider.orders[0]!);
  assert.ok(returnedPayment);
  returnedPayment.amount_refunded = returnedPayment.amount;
  returnedPayment.refund_status = "full";
  // Same database and target name, but with only the WAL available at
  // the base backup. It lacks the accepted work and the custodian seal.
  const stale = await pg.restore(incident.epoch, true);
  settings.database = stale.url;
  await assert.rejects(run({ action: "reconcile", ...incident }));
  await stale.stop();
  const restored = await pg.restore(incident.epoch);
  settings.database = restored.url;
  const target = controlPool({ connectionString: restored.url });
  try {
    await assert.rejects(target.query("select 1"));
    process.env.CONTROL_RECOVERY_KEY = process.env.SERVICE_SECRET_KEY;
    await assert.rejects(run({ action: "reconcile", ...incident }));
    process.env.CONTROL_RECOVERY_KEY = randomBytes(32).toString("hex");
    await assert.rejects(run({ action: "reconcile", ...incident }));
    process.env.CONTROL_RECOVERY_KEY = recoveryKey;
    assert.deepEqual(await run({ action: "reconcile", ...incident }), {
      ...incident,
      remaining: true,
    });
    await assert.rejects(run({ action: "resume", ...incident }));
    await assert.rejects(target.query("select 1"));
    await run({ action: "reconcile", ...incident });
    await assert.rejects(run({ action: "resume", epoch: randomUUID() }));
    await run({ action: "resume", ...incident });
    await run({ action: "resume", ...incident });
    // A newly launched legacy worker must not be able to resolve even
    // publication or cleanup jobs from the pre-restore Redis queue.
    const worker = await promisify(execFile)(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import { getDeployment, getRecordedDeploymentCleanup } from "@repo/database/access-layer/deployment.dal";
      import { getPublication } from "@repo/database/access-layer/deployment-publication.dal";
      import { database } from "@repo/database";
      const resolved = await Promise.all([getDeployment(72,"owner"),getRecordedDeploymentCleanup(72,"owner"),getPublication(72,"owner")]);
      await database.$client.end();
      console.log(resolved.some(Boolean)?"open":"fenced");
    `,
      ],
      {
        env: {
          NODE_ENV: "test",
          ...toolEnvironment,
          BASE_DOMAIN: "fixture.invalid",
          DOTENV_CONFIG_PATH: "__no_dotenv__",
          DEV_DATABASE_URL: restored.url,
          PROD_DATABASE_URL: restored.url,
          CONTROL_AUTHORITY_DATABASE_URL: pg.reader,
        },
        windowsHide: true,
      },
    );
    assert.equal(worker.stdout.trim(), "fenced");
    const status =
      await target.query(`SELECT p.name, d."executionComplete",o.state, o.lease, c."revokedAt" IS NOT NULL AS revoked
     FROM "Projects" p JOIN "Apps" a ON a."projectId"=p.id
     JOIN "Deployments" d ON d."appId"=a.id
     JOIN "DeploymentDispatches" o ON o."deploymentId"=d.id
     JOIN "ServiceClientCredentials" c ON c."serviceId"=a.id`);
    assert.deepEqual(status.rows, [
      {
        name: "Atlas",
        executionComplete: true,
        state: "rejected",
        lease: null,
        revoked: true,
      },
    ]);
    const holds =
      await target.query(`SELECT s.state, s.execution->>'state' AS observation,
      s.execution->>'sequence' AS sequence,s.execution->>'pending' AS pending,
      n."drainingAt" IS NOT NULL AND n.receipt IS NULL AS quarantined,
      m.status,m."leaseId" FROM "ResourceStarts" s JOIN "WorkloadNodes" n ON n.id=s."nodeId"
      JOIN "OwnerNotices" m ON m."ownerId"=s."ownerId"`);
    assert.deepEqual(holds.rows, [
      {
        state: "recovery",
        observation: "unknown",
        sequence: "18",
        pending: "false",
        quarantined: true,
        status: "review",
        leaseId: null,
      },
    ]);
    const receipts = await target.query(
      `SELECT status,"leaseId" FROM "OwnerNotices" WHERE "ownerId"='delivered'`,
    );
    assert.deepEqual(receipts.rows, [{ status: "delivered", leaseId: null }]);
    const audit = await target.query(`SELECT actor FROM "SecurityAudit"
      WHERE action IN ('Node drain requested','Client credential revoked')`);
    assert.equal(audit.rowCount, 3);
    assert.ok(audit.rows.every((row) => row.actor === "Runtime controller"));
    const billing =
      await target.query(`SELECT q."ownerId",o.state,count(e."purchaseId")::integer AS grants
       FROM "PaymentOrders" o JOIN "AccountQuotes" q USING ("quoteId")
       LEFT JOIN "ComputeExtensions" e ON e."purchaseId"=o."quoteId"
       GROUP BY q."ownerId",o.state ORDER BY q."ownerId"`);
    assert.deepEqual(billing.rows, [
      { ownerId: "charged", state: "granted", grants: 1 },
      { ownerId: "refunded", state: "refunded", grants: 1 },
      { ownerId: "uncertain", state: "review", grants: 0 },
    ]);
    assert.equal(provider.orders.length, 3);
    const backlog =
      await target.query(`SELECT count(*)::integer AS held FROM "OwnerNotices"
      WHERE "ownerId"='batch' AND status='review' AND "dueAt" IS NULL`);
    assert.equal(backlog.rows[0].held, 31);
    const clear = () =>
      run({ action: "clear-node", ...incident, nodeId: idle.id });
    await assert.rejects(clear());
    const independent = await pg.authority.connect();
    try {
      await independent.query(
        `INSERT INTO "NodeRecoveryReviews"
        (epoch,"nodeId","hostId","bundleDigest","publicKey",revision,evidence)
        VALUES ($1,$2,repeat('d',64),repeat('a',64),'idle-key',1,gen_random_uuid())`,
        [incident.epoch, idle.id],
      );
    } finally {
      await independent.end();
    }
    await clear();
    const cleared = await target.query(
      'SELECT "drainingAt" IS NOT NULL AND receipt IS NULL AS drained FROM "WorkloadNodes" WHERE id=$1',
      [idle.id],
    );
    assert.equal(cleared.rows[0]?.drained, true);
    await assert.rejects(run({ action: "reconcile", ...incident }));
  } finally {
    await provider.close();
    await target.end();
  }
});
