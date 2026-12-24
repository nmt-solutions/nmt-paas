import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { db, published, stageJobRelease } from "./task-submission-fixture";

const {
  jobHistory,
  changeApiDependency,
  changeJobCompatibility,
  releaseStatus,
} = await import("../src/services/source-releases");
const { submitTask } = await import("../src/services/task-submission");

test("only the current owner can resume a published version in its production environment once", async () => {
  const job = await published();
  const { ownerId, input, target, releaseId } = job;
  const sibling = await published(ownerId, 256000, target);
  const accepted = await Effect.runPromise(submitTask(ownerId, input));
  const next = await stageJobRelease(job);
  await next.publish();
  const history = () => Effect.runPromise(jobHistory(ownerId, target));
  const first = (await history()).find((item) => item.releaseId === releaseId);
  assert.ok(first?.held);
  assert.ok(first.compatibility);
  const resume = { ...first.compatibility.target, action: "resume" as const };
  assert.equal(resume.releaseId, releaseId);
  assert.equal(resume.environmentId, target.environmentId);
  for (const invalid of [
    { environmentId: randomUUID() },
    { projectId: target.projectId + 1 },
    { serviceId: sibling.target.serviceId },
  ]) {
    await assert.rejects(
      Effect.runPromise(
        changeJobCompatibility(ownerId, { ...resume, ...invalid }),
      ),
      { _tag: "ProjectUnavailable" },
    );
  }
  await assert.rejects(
    Effect.runPromise(changeJobCompatibility(randomUUID(), resume)),
    { _tag: "ProjectUnavailable" },
  );
  const results = await Promise.allSettled([
    Effect.runPromise(changeJobCompatibility(ownerId, resume)),
    Effect.runPromise(changeJobCompatibility(ownerId, resume)),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  await assert.rejects(
    Effect.runPromise(changeJobCompatibility(ownerId, resume)),
    {
      _tag: "ReviewChanged",
    },
  );
  const status = await Effect.runPromise(
    releaseStatus(ownerId, { ...target, requestId: next.requestId }),
  );
  assert.equal(status.proposal.held, 0);
  const [queued] = status.recentRuns;
  assert.equal(queued?.id, accepted.id);
  assert.equal(queued?.version, 1);
  assert.equal(queued?.retryHold, null);
});

test("another external change fences an old review and preserves the job release reason", async () => {
  const job = await published();
  const { ownerId, target, input, releaseId } = job;
  const accepted = await Effect.runPromise(submitTask(ownerId, input));
  const history = () => Effect.runPromise(jobHistory(ownerId, target));
  const original = (await history())[0]!.compatibility!.target;
  const change = (scope: typeof original, action: "flag" | "resume") =>
    Effect.runPromise(changeJobCompatibility(ownerId, { ...scope, action }));
  await change(original, "flag");
  const firstHold = (await history())[0]!;
  assert.ok(firstHold.held);
  assert.ok(firstHold.compatibility?.externalChange);
  const next = await stageJobRelease(job);
  await next.publish();
  const [current, older] = await history();
  assert.equal(current?.held, false);
  assert.equal(older?.compatibility?.heldByVersion, 2);
  assert.ok(older?.compatibility?.externalChange);
  const previous = older.compatibility.target;
  await change(current!.compatibility!.target, "flag");
  await change(previous, "flag");
  await assert.rejects(change(previous, "resume"), { _tag: "ReviewChanged" });
  const [stillHeld, latest] = await history();
  assert.ok(stillHeld?.held);
  assert.equal(latest?.compatibility?.heldByVersion, 2);
  assert.ok(latest?.compatibility?.externalChange);
  await assert.rejects(
    change(
      { ...latest.compatibility.target, releaseId: next.requestId },
      "resume",
    ),
    { _tag: "ReviewChanged" },
  );
  await change(latest.compatibility.target, "resume");
  await assert.rejects(change(original, "flag"), { _tag: "ReviewChanged" });
  const reviewed = (await history()).find(
    (item) => item.releaseId === releaseId,
  );
  assert.ok(reviewed?.compatibility?.reviewedAt);
  assert.equal(reviewed.held, false);
  const status = await Effect.runPromise(
    releaseStatus(ownerId, { ...target, requestId: releaseId }),
  );
  assert.equal(status.proposal.held, 1);
  assert.equal(status.recentRuns[0]?.id, accepted.id);
  assert.equal(status.recentRuns[0]?.retryHold, null);
  assert.equal((await history())[0]?.held, true);
  const mail = await db.query(
    `SELECT "heldReleaseIds" FROM "JobReviewEmailOutbox" WHERE "ownerId"=$1`,
    [ownerId],
  );
  assert.deepEqual(mail.rows, [{ heldReleaseIds: [releaseId] }]);
});

test("a held release stays reviewable beyond the twenty latest builds", async () => {
  const job = await published();
  const { ownerId, target, releaseId, input } = job;
  await Effect.runPromise(submitTask(ownerId, input));
  for (let index = 0; index < 20; index++) {
    const next = await stageJobRelease(job);
    await next.publish();
  }
  const recent = await Effect.runPromise(jobHistory(ownerId, target));
  assert.equal(recent.length, 20);
  const before = recent.at(-1)!.releaseId;
  const older = () =>
    Effect.runPromise(jobHistory(ownerId, { ...target, before }));
  const [first] = await older();
  assert.equal(first?.releaseId, releaseId);
  assert.ok(first.compatibility);
  assert.equal(first.compatibility.heldByVersion, 21);
  await Effect.runPromise(
    changeJobCompatibility(ownerId, {
      ...first.compatibility.target,
      action: "resume",
    }),
  );
  assert.equal((await older())[0]?.held, false);
});

test("review requires the live API version, declaration and exact hold identity", async () => {
  const job = await published();
  const { ownerId, target, releaseId } = job;
  const backendId = randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
     VALUES ($1,$2,'Ledger','backend',$3)`,
    [backendId, target.projectId, ownerId],
  );
  const api = async () => {
    const status = await Effect.runPromise(
      releaseStatus(ownerId, { ...target, requestId: releaseId }),
    );
    return status.api!.target;
  };
  const read = async () => {
    const [entry] = await Effect.runPromise(jobHistory(ownerId, target));
    assert.ok(entry?.compatibility);
    return entry.compatibility;
  };
  const resume = (review: Awaited<ReturnType<typeof read>>) =>
    Effect.runPromise(
      changeJobCompatibility(ownerId, {
        ...review.target,
        action: "resume",
      }),
    );
  await Effect.runPromise(
    changeApiDependency(ownerId, { ...(await api()), linked: true }),
  );
  await Effect.runPromise(
    changeJobCompatibility(ownerId, {
      ...(await read()).target,
      action: "flag",
    }),
  );
  const waiting = await read();
  assert.deepEqual(waiting.dependencies, { [backendId]: null });

  // Change only the routing evidence in this fixture. A review must
  // recheck production even if the hold snapshot hasn't caught up.
  const version = randomUUID();
  await db.query(
    `INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId",
       "serviceId",workload,hardware,state,deadline,plan,release,execution)
     SELECT "ownerId",gen_random_uuid(),"projectId","environmentId",$2,'backend',
       hardware,'released',now(),plan,$3,$4 FROM "ResourceStarts" WHERE "requestId"=$1`,
    [
      releaseId,
      backendId,
      { id: version, commit: "b".repeat(40) },
      { generation: 1, state: "stopped", production: "serving" },
    ],
  );
  await assert.rejects(resume(waiting), { _tag: "ReviewChanged" });
  const current = await read();
  assert.deepEqual(current.dependencies, { [backendId]: version });
  // Isolate the case where even the entire reason and version are identical.
  await db.query(
    `UPDATE "ResourceStarts" SET release=jsonb_set(release,
       '{compatibilityHold,id}',to_jsonb(gen_random_uuid()))
     WHERE "requestId"=$1`,
    [releaseId],
  );
  await assert.rejects(resume(current), { _tag: "ReviewChanged" });
  const linked = await read();
  await Effect.runPromise(
    changeApiDependency(ownerId, { ...(await api()), linked: false }),
  );
  await assert.rejects(resume(linked), { _tag: "ReviewChanged" });
  const detached = await read();
  assert.deepEqual(detached.dependencies, {});
  assert.ok(detached.externalChange);
  await resume(detached);
});

test("a concurrent publication always leaves the older run waiting for fresh review", async () => {
  const job = await published();
  const { ownerId, input, target } = job;
  await Effect.runPromise(submitTask(ownerId, input));
  const history = () => Effect.runPromise(jobHistory(ownerId, target));
  const first = (await history())[0]!;
  await Effect.runPromise(
    changeJobCompatibility(ownerId, {
      ...first.compatibility!.target,
      action: "flag",
    }),
  );
  const old = (await history())[0]!.compatibility!.target;
  const next = await stageJobRelease(job);
  const [result] = await Promise.all([
    Effect.runPromise(
      changeJobCompatibility(ownerId, { ...old, action: "resume" }).pipe(
        Effect.result,
      ),
    ),
    next.publish(),
  ]);
  if (result._tag === "Failure")
    assert.equal(result.failure._tag, "ReviewChanged");
  const [, older] = await history();
  assert.ok(older?.held);
  assert.equal(older.compatibility?.heldByVersion, 2);
  await assert.rejects(
    Effect.runPromise(
      changeJobCompatibility(ownerId, { ...old, action: "resume" }),
    ),
    { _tag: "ReviewChanged" },
  );
});
