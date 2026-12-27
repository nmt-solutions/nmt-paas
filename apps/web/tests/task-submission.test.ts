import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { db, published, stageJobRelease } from "./task-submission-fixture";
import { machine } from "./task-machine.fixture";

const { submitTask } = await import("../src/services/task-submission");

test("submission respects withdrawn runtime evidence and leaves the idempotency key available", async () => {
  const { RuntimeEvidence } = await import("../src/services/service-hardware");
  const { ownerId, input } = await published();
  const attempt = submitTask(ownerId, input);
  await assert.rejects(
    Effect.runPromise(
      attempt.pipe(Effect.provideService(RuntimeEvidence, null)),
    ),
    { reason: "size" },
  );
  const accepted = await Effect.runPromise(
    submitTask(ownerId, { ...input, payload: "different" }),
  );
  assert.equal(accepted.state, "queued");
});

test("one job publication commits one review email for the owner and only the affected releases", async () => {
  const job = await published();
  const { ownerId, input, target, releaseId } = job;
  const sibling = await published(ownerId, 256000, target);
  const other = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  await Effect.runPromise(
    submitTask(ownerId, { ...input, idempotencyKey: "second" }),
  );
  await Effect.runPromise(
    submitTask(ownerId, { ...sibling.input, idempotencyKey: "sibling" }),
  );
  const otherRun = await Effect.runPromise(
    submitTask(other.ownerId, other.input),
  );
  const { readTaskRelease } = await import("../src/services/task-release-pins");
  const { database } = await import("@repo/database");
  const pin = () =>
    database.transaction((tx) =>
      Effect.runPromise(
        readTaskRelease(tx, { ...target, ownerId, runId: run.id }),
      ),
    );
  const original = await pin();
  assert.equal(original?.held, false);
  const next = await stageJobRelease(job);

  // A local sink reads only the durable mail requests, never a guest payload.
  async function mailbox() {
    const result = await db.query<{
      ownerId: string;
      releaseId: string;
      heldReleaseIds: string[];
    }>(
      `SELECT "ownerId","releaseId","heldReleaseIds" FROM "JobReviewEmailOutbox"
       WHERE "ownerId" IN ($1,$2) ORDER BY "releaseId"`,
      [ownerId, other.ownerId],
    );
    return result.rows;
  }

  const failed = await stageJobRelease(job);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution-'publication'
     WHERE "ownerId"=$1 AND "requestId"=$2`,
    [ownerId, failed.requestId],
  );
  await failed.publish();
  assert.deepEqual(await pin(), original);
  assert.deepEqual(await mailbox(), []);

  await assert.rejects(
    next.publish(() => {
      throw new Error("Lost before commit");
    }),
    /Lost before commit/,
  );
  assert.deepEqual(await pin(), original);
  assert.deepEqual(await mailbox(), []);

  await Promise.all([next.publish(), next.publish()]);
  assert.deepEqual(await pin(), { ...original, held: true });
  assert.deepEqual(await mailbox(), [
    { ownerId, releaseId: next.requestId, heldReleaseIds: [releaseId] },
  ]);
  const latest = await Effect.runPromise(
    submitTask(ownerId, {
      ...input,
      idempotencyKey: "third",
    }),
  );
  assert.equal(latest.version, 2);
  const third = await stageJobRelease(job);
  await third.publish();
  await next.publish();
  const emails = await mailbox();
  assert.equal(emails.length, 2);
  const review = emails.find((email) => email.releaseId === third.requestId);
  assert.equal(review?.ownerId, ownerId);
  assert.deepEqual(
    [...review.heldReleaseIds].sort(),
    [releaseId, next.requestId].sort(),
  );
  assert.deepEqual(await Effect.runPromise(submitTask(ownerId, input)), run);

  const { cancelTask } = await import("../src/services/task-cancellation");
  await Effect.runPromise(cancelTask(other.ownerId, { runId: otherRun.id }));
  const unrelated = await stageJobRelease(other);
  await unrelated.publish();
  assert.deepEqual(await mailbox(), emails);
});

test("a new pin requires a safe policy within the current plan even after a downgrade", async () => {
  for (const [plan, limit] of [
    ["Free", 3],
    ["Starter", 5],
    ["Pro", 10],
  ] as const) {
    for (const retry of [
      { safe: true, maxAdditionalAttempts: limit + 1 },
      { safe: false, maxAdditionalAttempts: 1 },
      { safe: true, maxAdditionalAttempts: limit },
    ]) {
      const { ownerId, input } = await published(
        undefined,
        256000,
        undefined,
        900,
        retry,
      );
      await db.query('UPDATE "UserAccounts" SET plan=$1 WHERE "ownerId"=$2', [
        plan,
        ownerId,
      ]);
      const submit = () => Effect.runPromise(submitTask(ownerId, input));
      if (retry.maxAdditionalAttempts === limit) {
        const accepted = await submit();
        await db.query(
          `UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`,
          [ownerId],
        );
        assert.deepEqual(await submit(), accepted);
        if (plan !== "Free") {
          await assert.rejects(
            Effect.runPromise(
              submitTask(ownerId, { ...input, idempotencyKey: "second" }),
            ),
            { reason: "size" },
          );
        }
      } else {
        await assert.rejects(submit(), { reason: "size" });
      }
    }
  }
});

test("simultaneous retries reserve a single payload, version and outbox intent", async () => {
  const { ownerId, input, releaseId } = await published();
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      Effect.runPromise(submitTask(ownerId, input)),
    ),
  );
  const first = results[0]!;
  assert.equal(first.version, 1);
  for (const result of results) assert.deepEqual(result, first);

  const pending = await db.query(
    `SELECT "runId", "releaseId", payload, "payloadBytes", deadline - "acceptedAt" = interval '7 days' AS bounded
    FROM "TaskRunOutbox" JOIN "TaskRuns" USING ("ownerId","runId")
    JOIN "TaskReleasePins" USING ("ownerId","runId")
    WHERE "ownerId"=$1`,
    [ownerId],
  );
  assert.equal(pending.rows.length, 1);
  assert.equal(pending.rows[0].runId, first.id);
  assert.equal(pending.rows[0].releaseId, releaseId);
  assert.equal(pending.rows[0].payload, '{"name":"Asha"}');
  assert.equal(pending.rows[0].payloadBytes, 15);
  assert.equal(pending.rows[0].bounded, true);
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const recent = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.deepEqual(
    recent.map((run) => [run.id, run.expiresAt, run.expired]),
    [[first.id, null, false]],
  );
});

test("two projects compete for the last Free queue slot and the winner can still replay", async () => {
  const { ownerId, input } = await published();
  const sibling = await published(ownerId);
  for (let index = 1; index < 100; index++) {
    await Effect.runPromise(
      submitTask(ownerId, { ...input, idempotencyKey: String(index) }),
    );
  }
  const submit = (request: typeof input) =>
    Effect.runPromise(submitTask(ownerId, request));
  const attempts = await Promise.allSettled([
    submit(input),
    submit(sibling.input),
  ]);
  const accepted = attempts.filter((result) => result.status === "fulfilled");
  const refused = attempts.filter((result) => result.status === "rejected");
  assert.equal(accepted.length, 1);
  assert.equal(refused[0]?.reason.reason, "count");
  const winner = attempts[0]?.status === "fulfilled" ? input : sibling.input;
  assert.deepEqual(await submit(winner), accepted[0]?.value);
  const { accountPlan } = await import("../src/services/account");
  const plan = await Effect.runPromise(accountPlan(ownerId));
  assert.equal(plan.capacity.queueSlots, 100);
  assert.equal(plan.capacity.queueBytes, 1_500);
  assert.equal(plan.limits.maxQueuedRuns, 100);
  assert.equal(plan.limits.maxQueuedPayloadBytes, 32_000_000);
});

test("a downgrade retains the previous queue and admits exactly 32 MB across projects", async () => {
  const { ownerId, input } = await published(undefined, 1_000_000);
  const sibling = await published(ownerId);
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  for (let index = 0; index < 32; index++) {
    const payload = "a".repeat(index === 31 ? 999_995 : 999_998);
    await Effect.runPromise(
      submitTask(ownerId, { ...input, payload, idempotencyKey: String(index) }),
    );
  }
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  const exact = { ...sibling.input, payload: "x" };
  const accepted = await Effect.runPromise(submitTask(ownerId, exact));
  await assert.rejects(
    Effect.runPromise(
      submitTask(ownerId, { ...exact, idempotencyKey: "over", payload: 0 }),
    ),
    { reason: "bytes" },
  );
  assert.deepEqual(
    await Effect.runPromise(submitTask(ownerId, exact)),
    accepted,
  );
});

test("the pinned version's UTF-8 payload bound includes JSON encoding and rejects without reserving a key", async () => {
  const { ownerId, input } = await published();
  const payload = "é".repeat(127_999);
  const submit = (value: string) =>
    Effect.runPromise(submitTask(ownerId, { ...input, payload: value }));
  await assert.rejects(submit(payload + "a"), { reason: "payload" });
  const accepted = await submit(payload);
  assert.equal(accepted.version, 1);
  const pins = await db.query(
    `SELECT "runId" FROM "TaskReleasePins" WHERE "ownerId"=$1`,
    [ownerId],
  );
  assert.deepEqual(pins.rows, [{ runId: accepted.id }]);
});

test("an outbox failure rolls back the key, pin and reservation before a caller retries", async () => {
  const { ownerId, input } = await published();
  await db.query(
    `ALTER TABLE "TaskRunOutbox" ADD CONSTRAINT offline CHECK (false) NOT VALID`,
  );
  try {
    await assert.rejects(Effect.runPromise(submitTask(ownerId, input)), {
      reason: "storage",
    });
  } finally {
    await db.query(`ALTER TABLE "TaskRunOutbox" DROP CONSTRAINT offline`);
  }
  const saved = await Effect.runPromise(
    submitTask(ownerId, { ...input, payload: null }),
  );
  const pins = await db.query(
    `SELECT "runId" FROM "TaskReleasePins" WHERE "ownerId"=$1`,
    [ownerId],
  );
  assert.deepEqual(pins.rows, [{ runId: saved.id }]);
});

test("an active run and its key have no expiry, and terminal data can expire before the key", async () => {
  const { ownerId, input } = await published();
  const original = await Effect.runPromise(submitTask(ownerId, input));
  await db.query(`DELETE FROM "TaskRunOutbox" WHERE "ownerId"=$1`, [ownerId]);
  const erase = () =>
    db.query(`UPDATE "TaskRuns" SET payload=null WHERE "ownerId"=$1`, [
      ownerId,
    ]);
  const forget = () =>
    db.query(`DELETE FROM "TaskRuns" WHERE "ownerId"=$1`, [ownerId]);
  await assert.rejects(erase(), /retention/);
  await assert.rejects(forget(), /retention/);
  await db.query(
    `UPDATE "TaskRuns" SET state='terminal', "terminalAt"=now() WHERE "ownerId"=$1`,
    [ownerId],
  );
  await assert.rejects(erase(), /retention/);
  await assert.rejects(forget(), /retention/);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).id,
    original.id,
  );
});

test("the original receipt survives expiry of a Free payload eight days after terminal state", async () => {
  const { ownerId, input } = await published();
  // Backdate acceptance in the disposable schema, keeping every guard active.
  await db.query(
    `ALTER TABLE "TaskRuns" ALTER COLUMN "acceptedAt"
      SET DEFAULT statement_timestamp() - interval '45 days'`,
  );
  let original;
  try {
    original = await Effect.runPromise(submitTask(ownerId, input));
  } finally {
    await db.query(
      `ALTER TABLE "TaskRuns" ALTER COLUMN "acceptedAt" SET DEFAULT statement_timestamp()`,
    );
  }
  await db.query(`DELETE FROM "TaskRunOutbox" WHERE "ownerId"=$1`, [ownerId]);
  await assert.rejects(
    db.query(`DELETE FROM "TaskRuns" WHERE "ownerId"=$1`, [ownerId]),
    /retention/,
  );
  assert.deepEqual(
    await Effect.runPromise(submitTask(ownerId, input)),
    original,
  );
  await db.query(
    `UPDATE "TaskRuns" SET state='terminal', "terminalAt"=now()-interval '8 days' WHERE "ownerId"=$1`,
    [ownerId],
  );
  const beforeCollection = await Effect.runPromise(submitTask(ownerId, input));
  assert.equal(beforeCollection.expired, true);
  await db.query(`UPDATE "TaskRuns" SET payload=null WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  await assert.rejects(
    db.query(`DELETE FROM "TaskRuns" WHERE "ownerId"=$1`, [ownerId]),
    /retention/,
  );
  const replay = await Effect.runPromise(submitTask(ownerId, input));
  assert.equal(replay.id, original.id);
  assert.equal(replay.state, "terminal");
  assert.equal(replay.expired, true);
  await assert.rejects(
    Effect.runPromise(submitTask(ownerId, { ...input, payload: null })),
    { reason: "conflict" },
  );
});

test("backend credentials bind one current owner, active consumer and job source", async () => {
  const { issueTaskKey } = await import("../src/services/task-credentials");
  const { triggerTask } = await import("../src/services/task-submission");
  const { ownerId, target, settingsScope, releaseId } = await published();
  const consumerId = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const grant = { ...target, registrationId: releaseId, revision, consumerId };
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId",name,kind,"createdBy")
    VALUES ($1,$2,'Store','backend',$3)`,
    [consumerId, target.projectId, ownerId],
  );
  const issue = (owner = ownerId) =>
    Effect.runPromise(issueTaskKey(owner, grant));
  await assert.rejects(issue(), { reason: "scope" });
  await db.query(`UPDATE "ProjectServices" SET "jobSettings"=$1 WHERE id=$2`, [
    { scope: settingsScope, consumers: [consumerId], overrides: [], revision },
    target.serviceId,
  ]);
  await assert.rejects(issue("foreign"), { reason: "scope" });
  const { token } = await issue();
  const trigger = () =>
    Effect.runPromise(
      triggerTask("Bearer " + token, {
        taskId: "greet",
        idempotencyKey: "order",
        payload: null,
      }),
    );
  const original = await trigger();
  assert.equal((await trigger()).id, original.id);
  for (let i = 0; i < 118; i++) assert.equal((await trigger()).id, original.id);
  await assert.rejects(trigger(), { _tag: "ManagementLimited" });
  await db.query(
    'UPDATE "UserAccounts" SET plan=\'Starter\' WHERE "ownerId"=$1',
    [ownerId],
  );
  assert.equal((await trigger()).id, original.id);
  await assert.rejects(issue(), { reason: "scope" });
  await db.query(
    `UPDATE "ProjectServices" SET source=jsonb_set(source,'{repoId}','9999') WHERE id=$1`,
    [target.serviceId],
  );
  await assert.rejects(trigger(), { reason: "scope" });
  await db.query(
    `UPDATE "ProjectServices" SET source=jsonb_set(source,'{repoId}','4567') WHERE id=$1`,
    [target.serviceId],
  );
  await db.query(
    `UPDATE "ProjectServices" SET "createdBy"='foreign' WHERE id=$1`,
    [consumerId],
  );
  await assert.rejects(trigger());
  await db.query(`UPDATE "ProjectServices" SET "createdBy"=$1 WHERE id=$2`, [
    ownerId,
    consumerId,
  ]);
  await db.query(`UPDATE "Projects" SET "userId"='foreign' WHERE id=$1`, [
    target.projectId,
  ]);
  await assert.rejects(trigger(), { reason: "scope" });
  await db.query(`UPDATE "Projects" SET "userId"=$1 WHERE id=$2`, [
    ownerId,
    target.projectId,
  ]);
  await db.query(
    `UPDATE "TaskTriggerCredentials" SET "expiresAt"=now() WHERE "consumerId"=$1`,
    [consumerId],
  );
  await assert.rejects(trigger(), { _tag: "InvalidTaskKey" });
});

// Give the parent a real signed claim. Seed only the transport notification
// here, since other tests in this schema deliberately fill the outbox.
async function parentsOnNode(t: TestContext) {
  const node = await machine(t);
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  async function start(runId: string) {
    const notification = crypto.randomUUID();
    await db.query(
      `UPDATE "TaskRunOutbox" SET "notificationId"=$2, "dueAt"=now()+interval '30 seconds'
       WHERE "runId"=$1`,
      [runId, notification],
    );
    await Effect.runPromise(dispatchTask(notification));
    const [vm] = node.vms.values();
    assert.ok(vm);
    assert.equal(vm.requestId, runId);
    const { bootId, credentialId, ...command } = vm;
    const guest = { command, bootId, credentialId };
    const ticket = node.tickets.at(-1);
    assert.ok(ticket);
    return {
      guest,
      async finish() {
        await Effect.runPromise(
          submitTaskResult(guest, ticket.token + "\nnull"),
        );
        await Effect.runPromise(reconcileExecutions());
        assert.equal(node.vms.size, 0);
      },
    };
  }
  return start;
}

test("the verified running parent may submit ten children, including a race for its last slot", async (t) => {
  const start = await parentsOnNode(t);
  const { submitChildTask } = await import("../src/services/task-submission");
  const parent = await published();
  const { ownerId } = parent;
  const other = await published(ownerId, 256000, parent.target);
  const run = await Effect.runPromise(submitTask(ownerId, parent.input));
  const caller = await start(run.id);
  const child = (key: string) =>
    Effect.runPromise(
      submitChildTask(caller.guest, other.target.serviceId, {
        taskId: "greet",
        idempotencyKey: key,
        payload: null,
      }),
    );
  await assert.rejects(child("first"), { reason: "scope" });
  await db.query(`UPDATE "ProjectServices" SET "jobSettings"=$1 WHERE id=$2`, [
    {
      scope: other.settingsScope,
      consumers: [parent.target.serviceId],
      overrides: [],
      revision: crypto.randomUUID(),
    },
    other.target.serviceId,
  ]);
  const first = await child("first");
  for (let index = 2; index < 10; index++) await child(String(index));
  const results = await Promise.allSettled([child("ten"), child("eleven")]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    results.find((result) => result.status === "rejected")?.reason.reason,
    "fanout",
  );
  assert.deepEqual(await child("first"), first);
  await caller.finish();
  await assert.rejects(child("first"), { reason: "scope" });
});

async function tree(t: TestContext) {
  const start = await parentsOnNode(t);
  const { submitChildTask } = await import("../src/services/task-submission");
  const root = await published();
  const { ownerId } = root;
  const peer = await published(ownerId, 256000, root.target);
  for (const [callee, caller] of [
    [root, peer],
    [peer, root],
  ] as const) {
    await db.query(
      `UPDATE "ProjectServices" SET "jobSettings"=$1 WHERE id=$2`,
      [
        {
          scope: callee.settingsScope,
          consumers: [caller.target.serviceId],
          overrides: [],
          revision: crypto.randomUUID(),
        },
        callee.target.serviceId,
      ],
    );
  }
  const original = await Effect.runPromise(submitTask(ownerId, root.input));
  let active = await start(original.id);
  async function child(parent: { id: string; serviceId: string }) {
    const serviceId =
      parent.serviceId === root.target.serviceId
        ? peer.target.serviceId
        : root.target.serviceId;
    if (active.guest.command.requestId !== parent.id) {
      await active.finish();
      active = await start(parent.id);
    }
    const saved = await Effect.runPromise(
      submitChildTask(active.guest, serviceId, {
        taskId: "greet",
        idempotencyKey: crypto.randomUUID(),
        payload: null,
      }),
    );
    return { id: saved.id, serviceId };
  }
  return {
    root: { id: original.id, serviceId: root.target.serviceId },
    child,
    finish: () => active.finish(),
  };
}

test("five levels of fanout are allowed across job services", async (t) => {
  const { root, child, finish } = await tree(t);
  let leaf = root;
  for (let level = 1; level <= 5; level++) leaf = await child(leaf);
  await assert.rejects(child(leaf), { reason: "fanout" });
  await finish();
});

test("the Free root counts 100 descendants even after their payloads leave the queue", async (t) => {
  const { root, child, finish } = await tree(t);
  const parents = [];
  for (let index = 0; index < 10; index++) parents.push(await child(root));
  for (const parent of parents) {
    for (let index = 0; index < 9; index++) {
      const leaf = await child(parent);
      await db.query(
        `UPDATE "TaskRuns" SET state='terminal',"terminalAt"=clock_timestamp() WHERE "runId"=$1`,
        [leaf.id],
      );
    }
  }
  await assert.rejects(child(parents.at(-1)!), { reason: "fanout" });
  await finish();
});

test("a key is shared across tasks in one production environment, and reusable in a sibling project", async () => {
  const { ownerId, target, input } = await published();
  const peer = await published(ownerId, 256000, target);
  const sibling = await published(ownerId);
  const submit = (payload: Schema.Json) =>
    Effect.runPromise(submitTask(ownerId, { ...input, payload }));
  const original = await submit({
    name: "Asha",
    details: { tax: 2, total: 40 },
  });
  assert.deepEqual(
    await submit({ details: { total: 40, tax: 2 }, name: "Asha" }),
    original,
  );
  await assert.rejects(
    submit({ name: "Asha", details: { tax: 2, total: 41 } }),
    { reason: "conflict" },
  );
  await assert.rejects(Effect.runPromise(submitTask(ownerId, peer.input)), {
    reason: "conflict",
  });
  assert.notEqual(
    (await Effect.runPromise(submitTask(ownerId, sibling.input))).id,
    original.id,
  );
});
