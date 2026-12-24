import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { db, published, stageJobRelease } from "./task-submission-fixture";

const { changeApiDependency, jobHistory, releaseStatus } =
  await import("../src/services/source-releases");
const { submitTask } = await import("../src/services/task-submission");

test("declaring an API updates an existing publication hold without resuming its run", async () => {
  const job = await published();
  const { ownerId, target, releaseId, input } = job;
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const next = await stageJobRelease(job);
  await next.publish();
  const backendId = randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
      VALUES ($1,$2,'Ledger','backend',$3)`,
    [backendId, target.projectId, ownerId],
  );
  const hold = async () => {
    const rows = await db.query(
      `SELECT release->'compatibilityHold' AS hold FROM "ResourceStarts"
       WHERE "ownerId"=$1 AND "requestId"=$2`,
      [ownerId, releaseId],
    );
    return rows.rows[0].hold;
  };
  const previous = await hold();
  const status = () =>
    Effect.runPromise(
      releaseStatus(ownerId, { ...target, requestId: next.requestId }),
    );
  const api = (await status()).api!;
  await Effect.runPromise(
    changeApiDependency(ownerId, { ...api.target, linked: true }),
  );
  const current = await hold();
  assert.deepEqual(current.dependencies, { [backendId]: null });
  assert.notEqual(current.id, previous.id);
  assert.deepEqual(current.jobRelease, {
    releaseId: next.requestId,
    version: 2,
  });
  const [queued] = (await status()).recentRuns;
  assert.equal(queued?.id, run.id);
  assert.equal(queued?.retryHold, "compatibility");
  assert.equal(queued?.heldByVersion, 2);
  assert.equal(queued?.version, 1);
});

test("a job binds the production version on declaration and again at publication", async () => {
  const job = await published();
  const { ownerId, target, releaseId } = job;
  const backendId = randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,$2,'Ledger','backend',$3)`,
    [backendId, target.projectId, ownerId],
  );
  async function production(generation: number) {
    const id = randomUUID();
    await db.query(
      `INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId",
         "serviceId",workload,hardware,state,deadline,plan,release,execution)
       SELECT "ownerId",gen_random_uuid(),"projectId","environmentId",$2,'backend',
         hardware,'released',now(),plan,$3,$4 FROM "ResourceStarts" WHERE "requestId"=$1`,
      [
        releaseId,
        backendId,
        { id, commit: "a".repeat(40) },
        { generation, state: "stopped", production: "serving" },
      ],
    );
    return id;
  }
  const first = await production(1);
  const status = () =>
    Effect.runPromise(
      releaseStatus(ownerId, { ...target, requestId: releaseId }),
    );
  const { api } = await status();
  assert.ok(api);
  assert.deepEqual(api.target, {
    ...target,
    backendId,
    releaseId: first,
    revision: null,
  });
  const input = { ...api.target, linked: true };
  for (const invalid of [
    { serviceId: backendId },
    { backendId: target.serviceId },
    { environmentId: randomUUID() },
  ]) {
    await assert.rejects(
      Effect.runPromise(changeApiDependency(ownerId, { ...input, ...invalid })),
      { _tag: "ProjectUnavailable" },
    );
  }
  await assert.rejects(
    Effect.runPromise(changeApiDependency(randomUUID(), input)),
    { _tag: "ProjectUnavailable" },
  );
  await Effect.runPromise(changeApiDependency(ownerId, input));
  await assert.rejects(
    Effect.runPromise(
      changeApiDependency(ownerId, { ...input, linked: false }),
    ),
    { _tag: "ReviewChanged" },
  );
  const linked = (await status()).api!;
  const accepted = await Effect.runPromise(submitTask(ownerId, job.input));
  const next = await stageJobRelease(job);
  const second = await production(2);
  await assert.rejects(
    Effect.runPromise(
      changeApiDependency(ownerId, { ...linked.target, linked: false }),
    ),
    { _tag: "ReviewChanged" },
  );
  await next.publish();
  const { inspectTaskRun } = await import("../src/services/task-result");
  const detail = await Effect.runPromise(inspectTaskRun(ownerId, accepted.id));
  assert.equal(detail.releaseId, releaseId);
  assert.deepEqual(detail.apiAtAcceptance, {
    linked: true,
    backendId,
    name: "Ledger",
    releaseId: first,
    commit: "a".repeat(40),
  });
  assert.equal(detail.compatibility?.linked?.target.releaseId, second);
  const history = await Effect.runPromise(jobHistory(ownerId, target));
  assert.deepEqual(
    history.map((row) => [row.releaseId, row.apiDependencies]),
    [
      [next.requestId, { [backendId]: second }],
      [releaseId, { [backendId]: first }],
    ],
  );
});
