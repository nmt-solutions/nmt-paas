import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { db, leaveTaskStorage, published } from "./task-submission-fixture";

const { submitTask } = await import("../src/services/task-submission");
const { createDeploymentLogs, readDeploymentLogs } =
  await import("@repo/database/access-layer/deployment-logs.dal");

async function deployment() {
  const { ownerId, input } = await published();
  const { rows } = await db.query<{ appId: number; id: number }>(
    `WITH app AS (
      INSERT INTO "Apps" ("appName","projectId","gitProvider","repoId","createdBy")
      VALUES ('Reports',$1,'github',1,$2) RETURNING id
    )
    INSERT INTO "Deployments" ("appId","repoId",branch,commit,status,env,"userId","createdBy")
    SELECT id,1,'main','abc123','building','production',$2,$2 FROM app
    RETURNING "appId"::int,id`,
    [input.projectId, ownerId],
  );
  const { appId, id: deploymentId } = rows[0]!;
  return {
    ownerId,
    input,
    deploymentId,
    write: (message: string) =>
      createDeploymentLogs({
        deploymentId,
        ownerId,
        createdBy: "builder",
        message,
      }),
    read: () =>
      readDeploymentLogs({ appId, deploymentId, userId: ownerId, limit: 100 }),
  };
}

test("deployment output and task data compete for the same final UTF-8 bytes", async () => {
  const { ownerId, input, write, read } = await deployment();
  await leaveTaskStorage(ownerId, 17);
  const run = await Effect.runPromise(submitTask(ownerId, input));
  await Promise.all([write("é"), write("é")]);
  const history = await read();
  assert.deepEqual(
    history?.logs.map((line) => line.message),
    ["é"],
  );
  assert.equal(history?.notice, "storage");
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).id,
    run.id,
  );
  await assert.rejects(
    Effect.runPromise(
      submitTask(ownerId, { ...input, idempotencyKey: "next", payload: 1 }),
    ),
    { reason: "objects" },
  );
});

test("Free truncates a burst at a character boundary and enforces the complete execution ceiling", async () => {
  const { deploymentId, write, read } = await deployment();
  // The first burst has three bytes left. The next write has room for
  // one two-byte character, and the final byte is still usable.
  await db.query(
    `INSERT INTO "DeploymentLogs" ("deploymentId",message,"createdBy")
    VALUES ($1,repeat('x',99997),'builder')`,
    [deploymentId],
  );
  await write("éé");
  await write("!");
  const burst = await read();
  assert.equal(burst?.notice, "rate");
  assert.deepEqual(
    burst?.logs.slice(-2).map((log) => log.message),
    ["é", "!"],
  );
  await db.query(
    `UPDATE "DeploymentLogs" SET "createdAt"=now()-interval '8 days' WHERE "deploymentId"=$1`,
    [deploymentId],
  );
  await db.query(
    `INSERT INTO "DeploymentLogs" ("deploymentId",message,"createdBy","createdAt")
    VALUES ($1,repeat('x',9899999),'builder',now()-interval '1 day')`,
    [deploymentId],
  );
  await write("ab");
  const complete = await read();
  assert.equal(complete?.notice, "execution");
  assert.equal(complete?.logs.at(-1)?.message, "a");
});

for (const [plan, rate, days] of [
  ["Starter", 250000, 14],
  ["Pro", 1000000, 30],
] as const) {
  test(`${plan} applies its exact burst and keeps the original log window after a plan change`, async () => {
    const { ownerId, deploymentId, write, read } = await deployment();
    await db.query('UPDATE "UserAccounts" SET plan=$2 WHERE "ownerId"=$1', [
      ownerId,
      plan,
    ]);
    await write("x".repeat(rate + 1));
    assert.equal((await read())?.notice, "rate");
    await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
      ownerId,
    ]);
    await db.query(`UPDATE "Deployments" SET status='success' WHERE id=$1`, [
      deploymentId,
    ]);
    const { rows } = await db.query(
      `
      SELECT octet_length(l.message) AS bytes,
        round(extract(epoch FROM d."logExpiresAt"-statement_timestamp())/86400)::int AS days
      FROM "DeploymentLogs" l JOIN "Deployments" d ON d.id=l."deploymentId"
      WHERE d.id=$1`,
      [deploymentId],
    );
    assert.deepEqual(rows, [{ bytes: rate, days }]);
  });
}

test("a completed build expires independently of later cleanup or an account upgrade", async () => {
  const { ownerId, input, deploymentId, write, read } = await deployment();
  await leaveTaskStorage(ownerId, 15);
  await write("Saved");
  await db.query(
    `UPDATE "DeploymentLogs" SET "createdAt"=now()-interval '8 days' WHERE "deploymentId"=$1`,
    [deploymentId],
  );
  assert.equal((await read())?.logs[0]?.message, "Saved");
  await db.query(
    `UPDATE "Deployments" SET status='success',"executionComplete"=true WHERE id=$1`,
    [deploymentId],
  );
  assert.equal((await read())?.logs[0]?.message, "Saved");
  await db.query(`UPDATE "UserAccounts" SET plan='Pro' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  // Move only this disposable deployment to the end of its 7-day window.
  await db.query(
    `UPDATE "Deployments" SET "logExpiresAt"="logExpiresAt"-interval '7 days' WHERE id=$1`,
    [deploymentId],
  );
  await write("Late");
  const expired = await read();
  assert.equal(expired?.notice, "expired");
  assert.deepEqual(expired?.logs, []);
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  await assert.rejects(Effect.runPromise(submitTask(ownerId, input)), {
    reason: "objects",
  });
  const { collectExpiredDeploymentLogs } =
    await import("@repo/database/access-layer/deployment-logs.dal");
  await collectExpiredDeploymentLogs();
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "queued",
  );
});
