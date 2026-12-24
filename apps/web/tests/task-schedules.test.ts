import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, test } from "node:test";
import * as Effect from "effect/Effect";
import { db, leaveTaskStorage, published } from "./task-submission-fixture";

const { submitTask } = await import("../src/services/task-submission");
const { saveSchedule, removeSchedule, sweepSchedules } =
  await import("../src/services/task-schedules");

// The worker scans all accounts. Give each scenario its own set of timers.
beforeEach(async () => {
  await db.query('DELETE FROM "TaskSchedules"');
});

const tick = () => Effect.runPromise(sweepSchedules());

const queued = async (ownerId: string) =>
  (
    await db.query('SELECT "runId" FROM "TaskRunOutbox" WHERE "ownerId"=$1', [
      ownerId,
    ])
  ).rowCount;

function schedule(
  job: Awaited<ReturnType<typeof published>>,
  intervalMinutes = 1,
) {
  return {
    ...job.target,
    registrationId: job.releaseId,
    requestId: randomUUID(),
    taskId: job.input.taskId,
    payload: job.input.payload,
    intervalMinutes,
  };
}

test("two projects compete for the last Free schedule and only its owner can release the slot", async () => {
  const job = await published();
  const { ownerId } = job;
  const sibling = await published(ownerId);
  const save = (input: ReturnType<typeof schedule>) =>
    Effect.runPromise(saveSchedule(ownerId, input));

  const first = schedule(job);
  const saved = await save(first);
  await assert.rejects(
    save({ ...schedule(sibling), requestId: first.requestId }),
    { reason: "scheduleConflict" },
  );
  await Promise.all([2, 3, 4].map((minutes) => save(schedule(job, minutes))));
  const results = await Promise.allSettled([
    save(schedule(job)),
    save(schedule(sibling)),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    results.find((result) => result.status === "rejected")?.reason.reason,
    "schedules",
  );
  assert.deepEqual(await save(first), saved);
  const drop = { ...job.target, scheduleId: saved.id };
  await assert.rejects(Effect.runPromise(removeSchedule(randomUUID(), drop)), {
    reason: "scope",
  });
  await assert.rejects(
    Effect.runPromise(removeSchedule(ownerId, { ...drop, ...sibling.target })),
    { reason: "scope" },
  );
  await assert.rejects(save(schedule(sibling)), { reason: "schedules" });
  await Effect.runPromise(removeSchedule(ownerId, drop));
  await save(schedule(sibling));
  assert.equal(
    (await db.query('SELECT * FROM "TaskRuns" WHERE "ownerId"=$1', [ownerId]))
      .rowCount,
    0,
  );
});

test("a schedule and a run share the last bytes of account storage across projects", async () => {
  const job = await published();
  const { ownerId } = job;
  const sibling = await published(ownerId);
  const payload = "é".repeat(6);
  await leaveTaskStorage(ownerId, Buffer.byteLength(JSON.stringify(payload)));
  const input = { ...schedule(job), payload };
  const save = () => Effect.runPromise(saveSchedule(ownerId, input));
  const submit = () =>
    Effect.runPromise(submitTask(ownerId, { ...sibling.input, payload }));
  const [saved, accepted] = await Promise.allSettled([save(), submit()]);
  if (saved.status === "fulfilled") {
    assert.equal(accepted.status, "rejected");
    assert.equal(accepted.reason.reason, "objects");
    assert.deepEqual(await save(), saved.value);
    await assert.rejects(submit(), { reason: "objects" });
  } else {
    assert.equal(saved.reason.reason, "objects");
    assert.equal(accepted.status, "fulfilled");
    assert.deepEqual(await submit(), accepted.value);
    await assert.rejects(save(), { reason: "objects" });
  }
  const expectedRuns = accepted.status === "fulfilled" ? 1 : 0;
  const counts = await db.query(
    `SELECT
       (SELECT count(*)::int FROM "TaskRuns" WHERE "ownerId"=$1) AS runs,
       (SELECT count(*)::int FROM "TaskReleasePins" WHERE "ownerId"=$1) AS pins,
       (SELECT count(*)::int FROM "TaskRunOutbox" WHERE "ownerId"=$1) AS notifications,
       (SELECT count(*)::int FROM "TaskSchedules" WHERE "ownerId"=$1) AS schedules`,
    [ownerId],
  );
  assert.deepEqual(counts.rows[0], {
    runs: expectedRuns,
    pins: expectedRuns,
    notifications: expectedRuns,
    schedules: 1 - expectedRuns,
  });
});

// Replace only the scheduler's database clock inside this disposable schema.
async function setMinute(minute: number, seconds = 0) {
  await db.query(`CREATE OR REPLACE FUNCTION "scheduleTime"() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT date_trunc('month', now(), 'UTC') +
    interval '${minute} minutes ${seconds} seconds' $$`);
}

test("competing workers recover a failed outbox write once for each due minute", async () => {
  const job = await published();
  const { ownerId } = job;
  await setMinute(100, 42);
  const { id } = await Effect.runPromise(
    saveSchedule(ownerId, schedule(job, 2)),
  );
  const receipts = async () =>
    (
      await db.query(
        `SELECT "runId", "releaseId", payload, origin, "scheduleId",
      extract(minute from "scheduledFor" at time zone 'UTC')::int AS minute,
      deadline - "acceptedAt" = interval '7 days' AS bounded
    FROM "TaskRuns" JOIN "TaskReleasePins" USING ("ownerId","runId")
    JOIN "TaskRunOutbox" USING ("ownerId","runId")
    WHERE "ownerId"=$1 ORDER BY "scheduledFor"`,
        [ownerId],
      )
    ).rows;

  await setMinute(101, 59);
  await tick();
  assert.deepEqual(await receipts(), []);
  await setMinute(102);
  await db.query(
    'ALTER TABLE "TaskRunOutbox" ADD CONSTRAINT offline CHECK (false) NOT VALID',
  );
  try {
    await assert.rejects(tick());
  } finally {
    await db.query('ALTER TABLE "TaskRunOutbox" DROP CONSTRAINT offline');
  }
  assert.equal(
    (
      await db.query('SELECT * FROM "TaskReleasePins" WHERE "ownerId"=$1', [
        ownerId,
      ])
    ).rowCount,
    0,
  );
  await Promise.all(Array.from({ length: 6 }, tick));
  await setMinute(102, 59);
  await tick();
  const first = await receipts();
  assert.equal(first.length, 1);
  assert.deepEqual(first[0], {
    runId: first[0].runId,
    releaseId: job.releaseId,
    payload: '{"name":"Asha"}',
    origin: { kind: "schedule", scheduleId: id },
    scheduleId: id,
    minute: 42,
    bounded: true,
  });
  await setMinute(104);
  await tick();
  const both = await receipts();
  assert.equal(both.length, 2);
  assert.deepEqual(both[0], first[0]);
  assert.notEqual(both[1].runId, first[0].runId);
  assert.equal(both[1].minute, 44);
  await Effect.runPromise(
    removeSchedule(ownerId, { ...job.target, scheduleId: id }),
  );
  await setMinute(106);
  await tick();
  assert.deepEqual(await receipts(), both);
});

test("a delayed save cannot restore a removed schedule or retain its input", async () => {
  const job = await published();
  const { ownerId } = job;
  const input = schedule(job);
  await setMinute(150);
  const { id } = await Effect.runPromise(saveSchedule(ownerId, input));
  await Effect.runPromise(
    removeSchedule(ownerId, { ...job.target, scheduleId: id }),
  );

  await assert.rejects(Effect.runPromise(saveSchedule(ownerId, input)), {
    reason: "removed",
  });
  const saved = await db.query(
    'SELECT payload FROM "TaskSchedules" WHERE "ownerId"=$1',
    [ownerId],
  );
  assert.equal(saved.rowCount, 0);
  await setMinute(151);
  await tick();
  const runs = await db.query(
    'SELECT "runId" FROM "TaskRuns" WHERE "ownerId"=$1',
    [ownerId],
  );
  assert.equal(runs.rowCount, 0);

  const replacement = await Effect.runPromise(
    saveSchedule(ownerId, schedule(job)),
  );
  assert.notEqual(replacement.id, id);
});

test("suspension skips due work even across a worker outage and restoration inside a due minute", async () => {
  const job = await published();
  const { ownerId } = job;
  await setMinute(200);
  await Effect.runPromise(saveSchedule(ownerId, schedule(job, 3)));
  const history = async () =>
    (
      await db.query(
        `SELECT "runId", deadline, extract(minute from "scheduledFor" at time zone 'UTC')::int AS minute
       FROM "TaskRuns" WHERE "ownerId"=$1 ORDER BY "scheduledFor"`,
        [ownerId],
      )
    ).rows;
  const allowance = (exhausted: boolean) =>
    db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=CASE WHEN $2 THEN "includedMilliCuMs" ELSE 0 END WHERE "ownerId"=$1`,
      [ownerId, exhausted],
    );
  await setMinute(203);
  await tick();
  const first = await history();
  assert.equal(first.length, 1);
  await allowance(true);
  await setMinute(206);
  await tick();
  assert.deepEqual(await history(), first);
  await setMinute(218, 20);
  await allowance(false);
  await tick();
  assert.deepEqual(await history(), first);
  await setMinute(221);
  await tick();
  assert.deepEqual(
    (await history()).map((row) => row.minute),
    [23, 41],
  );
  await allowance(true);
  await setMinute(230, 50);
  await allowance(false);
  await tick();
  assert.equal((await history()).length, 2);
  await setMinute(233);
  await tick();
  const restored = await history();
  assert.deepEqual(
    restored.map((row) => row.minute),
    [23, 41, 53],
  );
  assert.deepEqual(restored[0], first[0]);
});

test("an extension restores future schedules without replaying a missed minute or skipping a funded one", async () => {
  const job = await published();
  const { ownerId } = job;
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputePurchase, applyVerifiedComputeUpgrade } =
    await import("../src/services/compute-purchases");
  const { monthStart } = await Effect.runPromise(accountPlan(ownerId));
  const buy = () =>
    Effect.runPromise(
      applyVerifiedComputePurchase({
        ownerId,
        monthStart,
        purchaseId: randomUUID(),
        cuHours: 100,
      }),
    );
  await setMinute(240);
  await Effect.runPromise(saveSchedule(ownerId, schedule(job)));
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [ownerId],
  );
  await setMinute(241, 30);
  await buy();
  await tick();
  assert.equal(await queued(ownerId), 0);
  await setMinute(242);
  await tick();
  assert.equal(await queued(ownerId), 1);
  await setMinute(243, 30);
  await buy();
  // An upgrade during a funded minute must not simulate restoration.
  await Effect.runPromise(
    applyVerifiedComputeUpgrade({
      ownerId,
      monthStart,
      plan: "Starter",
      includedMilliCuMs: 3_960_000_000_000,
    }),
  );
  await tick();
  assert.equal(await queued(ownerId), 2);
});

test("a downgrade limits occurrences across projects until a slot opens on retirement", async () => {
  const first = await published();
  const { ownerId } = first;
  const other = await published(ownerId);
  await setMinute(300);
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  for (let i = 0; i < 5; i++) {
    await Effect.runPromise(saveSchedule(ownerId, schedule(first)));
  }
  const extra = await Effect.runPromise(saveSchedule(ownerId, schedule(other)));
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  await setMinute(301);
  await Effect.runPromise(sweepSchedules());
  const runs = async () =>
    (
      await db.query(
        `SELECT "scheduleId","serviceId" FROM "TaskRuns" WHERE "ownerId"=$1`,
        [ownerId],
      )
    ).rows;
  const limited = await runs();
  assert.equal(limited.length, 5);
  assert.ok(limited.every((row) => row.serviceId === first.target.serviceId));
  await db.query(`UPDATE "ProjectServices" SET retirement=$2 WHERE id=$1`, [
    first.target.serviceId,
    { environmentId: first.target.environmentId, pending: [] },
  ]);
  await Effect.runPromise(sweepSchedules());
  assert.equal((await runs()).length, 5);
  await setMinute(302);
  await Effect.runPromise(sweepSchedules());
  assert.deepEqual(
    (await runs()).filter((row) => row.serviceId === other.target.serviceId),
    [{ scheduleId: extra.id, serviceId: other.target.serviceId }],
  );
});

test("a schedule cannot override the clock or follow a different owner, production environment or source", async () => {
  const job = await published();
  const { ownerId, target } = job;
  await setMinute(400);
  const input = schedule(job);
  const save = (extra: object) =>
    Effect.runPromise(saveSchedule(ownerId, { ...input, ...extra }));
  for (const invalid of [
    { intervalMinutes: 0 },
    { intervalMinutes: 0.5 },
    { nextAt: "2027-01-01" },
    { ownerId: "other" },
  ]) {
    await assert.rejects(save(invalid), { _tag: "SchemaError" });
  }
  await assert.rejects(save({ environmentId: randomUUID() }), {
    reason: "scope",
  });
  await assert.rejects(save({ registrationId: randomUUID() }), {
    reason: "task",
  });
  await assert.rejects(save({ taskId: "missing" }), { reason: "task" });
  await assert.rejects(save({ payload: "x".repeat(256000) }), {
    reason: "payload",
  });
  await save({});
  await assert.rejects(save({ intervalMinutes: 2 }), {
    reason: "scheduleConflict",
  });
  await db.query(`UPDATE "Projects" SET "userId"='other' WHERE id=$1`, [
    target.projectId,
  ]);
  await setMinute(401);
  await Effect.runPromise(sweepSchedules());
  await db.query(`UPDATE "Projects" SET "userId"=$2 WHERE id=$1`, [
    target.projectId,
    ownerId,
  ]);
  await db.query(
    `UPDATE "ProjectServices" SET source = source || '{"rootDirectory":"elsewhere"}'::jsonb WHERE id=$1`,
    [target.serviceId],
  );
  await setMinute(402);
  await Effect.runPromise(sweepSchedules());
  assert.equal(
    (
      await db.query('SELECT * FROM "TaskReleasePins" WHERE "ownerId"=$1', [
        ownerId,
      ])
    ).rowCount,
    0,
  );
});

test("a failing owner cannot block a different account's due work", async () => {
  const interrupted = await published();
  const healthy = await published();
  await setMinute(500);
  for (let i = 0; i < 5; i++) {
    await Effect.runPromise(
      saveSchedule(interrupted.ownerId, schedule(interrupted)),
    );
  }
  await setMinute(501);
  await Effect.runPromise(saveSchedule(healthy.ownerId, schedule(healthy)));
  await setMinute(502);
  await db.query(`ALTER TABLE "TaskRunOutbox" ADD CONSTRAINT unavailable
    CHECK ("ownerId" <> '${interrupted.ownerId}') NOT VALID`);
  try {
    await assert.rejects(tick());
  } finally {
    await db.query('ALTER TABLE "TaskRunOutbox" DROP CONSTRAINT unavailable');
  }
  assert.equal(await queued(healthy.ownerId), 1);
  await tick();
  assert.equal(await queued(interrupted.ownerId), 5);
  assert.equal(await queued(healthy.ownerId), 1);
});

test("after an exhausted month the next future minute follows the UTC reset", async () => {
  const job = await published();
  const { ownerId } = job;
  await setMinute(-2);
  await db.query(
    `INSERT INTO "MonthlyComputeGrants"
    ("ownerId","monthStart","catalogVersion","includedMilliCuMs","usedMilliCuMs")
    VALUES ($1,(date_trunc('month',now() at time zone 'UTC')-interval '1 month')::date,
    '2026-11-07.3',1000,1000)`,
    [ownerId],
  );
  await Effect.runPromise(saveSchedule(ownerId, schedule(job)));
  await setMinute(0, 10);
  await tick();
  const minutes = async () =>
    (
      await db.query(
        `SELECT to_char("scheduledFor" at time zone 'UTC','DD HH24:MI') AS due
     FROM "TaskRuns" WHERE "ownerId"=$1`,
        [ownerId],
      )
    ).rows;
  assert.deepEqual(await minutes(), []);
  await setMinute(1);
  await tick();
  assert.deepEqual(await minutes(), [{ due: "01 00:01" }]);
});

test("a storage limit skips only the due occurrence and leaves no release pin", async () => {
  const job = await published();
  const { ownerId } = job;
  await setMinute(500);
  const { id } = await Effect.runPromise(saveSchedule(ownerId, schedule(job)));
  await leaveTaskStorage(
    ownerId,
    Buffer.byteLength(JSON.stringify(job.input.payload)),
  );
  const status = async () => {
    const result = await db.query(
      `SELECT "lastSkipped",
         (SELECT count(*)::int FROM "TaskReleasePins" WHERE "ownerId"=$1) AS pins
       FROM "TaskSchedules" WHERE "ownerId"=$1 AND id=$2`,
      [ownerId, id],
    );
    return result.rows[0];
  };
  await setMinute(501);
  await tick();
  assert.deepEqual(await status(), { lastSkipped: "objects", pins: 0 });
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  await tick();
  assert.deepEqual(await status(), { lastSkipped: "objects", pins: 0 });
  await setMinute(502);
  await tick();
  assert.deepEqual(await status(), { lastSkipped: null, pins: 1 });
});

test("a full queue or compatibility hold skips the minute without leaving a pin", async () => {
  const job = await published();
  const { ownerId } = job;
  const sibling = await published(ownerId);
  await setMinute(600);
  await Effect.runPromise(saveSchedule(ownerId, schedule(job)));
  for (let i = 0; i < 100; i++) {
    await Effect.runPromise(
      submitTask(ownerId, { ...sibling.input, idempotencyKey: String(i) }),
    );
  }
  const pins = async () =>
    (
      await db.query(
        `SELECT "runId" FROM "TaskReleasePins" WHERE "ownerId"=$1 AND "releaseId"=$2`,
        [ownerId, job.releaseId],
      )
    ).rowCount;
  await setMinute(601);
  await tick();
  assert.equal(await pins(), 0);
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  await tick();
  assert.equal(await pins(), 0);
  await db.query(
    `UPDATE "ResourceStarts" SET release=release||'{"compatibilityHold":{"id":"review"}}'::jsonb
    WHERE "ownerId"=$1 AND "requestId"=$2`,
    [ownerId, job.releaseId],
  );
  await setMinute(602);
  await tick();
  await db.query(
    `UPDATE "ResourceStarts" SET release=release-'compatibilityHold'
    WHERE "ownerId"=$1 AND "requestId"=$2`,
    [ownerId, job.releaseId],
  );
  await tick();
  assert.equal(await pins(), 0);
  await setMinute(603);
  await tick();
  assert.equal(await pins(), 1);
});

test("the current publication controls each occurrence without moving accepted runs or falling back to a removed task", async () => {
  const job = await published();
  const { ownerId, releaseId } = job;
  await setMinute(700);
  const { id } = await Effect.runPromise(saveSchedule(ownerId, schedule(job)));
  const publish = async (version: number, taskId: string) => {
    const nextId = randomUUID();
    await db.query(
      `INSERT INTO "ResourceStarts"
        ("ownerId","requestId","projectId","environmentId","serviceId",workload,
        hardware,state,deadline,plan,release,execution)
       SELECT "ownerId",$3,"projectId","environmentId","serviceId",workload,
        hardware,state,deadline,plan,jsonb_set(release,'{id}',to_jsonb($3::uuid)),execution
       FROM "ResourceStarts" WHERE "ownerId"=$1 AND "requestId"=$2`,
      [ownerId, releaseId, nextId],
    );
    await db.query(
      `INSERT INTO "JobReleases" ("ownerId","releaseId","serviceId",version,implementation)
       SELECT "ownerId",$3,"serviceId",$4,
        jsonb_set(implementation,'{registration,tasks,0,id}',to_jsonb($5::text))
       FROM "JobReleases" WHERE "ownerId"=$1 AND "releaseId"=$2`,
      [ownerId, releaseId, nextId, version, taskId],
    );
    return nextId;
  };
  await setMinute(701);
  await tick();
  await publish(2, "replace");
  await setMinute(702);
  await tick();
  const current = await publish(3, "greet");
  await setMinute(703);
  await tick();
  const history = await db.query(
    `SELECT "releaseId",to_char("scheduledFor" at time zone 'UTC','HH24:MI') AS due
     FROM "TaskRuns" JOIN "TaskReleasePins" USING ("ownerId","runId")
     WHERE "ownerId"=$1 AND "scheduleId"=$2 ORDER BY "scheduledFor"`,
    [ownerId, id],
  );
  assert.deepEqual(history.rows, [
    { releaseId, due: "11:41" },
    { releaseId: current, due: "11:43" },
  ]);
});
