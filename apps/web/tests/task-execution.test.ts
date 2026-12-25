import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { signingKey } from "../../../tests/node-credentials.mjs";
import { deliverRun, machine } from "./task-machine.fixture";
import type { ReplicaRequest } from "./task-worker.fixture";
import { taskRedis } from "../test/task-redis";
import {
  db,
  leaveTaskStorage,
  published,
  stageJobRelease,
} from "./task-submission-fixture";

const { submitTask } = await import("../src/services/task-submission");
const { publishTaskNotifications } =
  await import("../src/services/task-dispatch");

async function changeCompatibility(
  ownerId: string,
  target: { projectId: number; serviceId: string },
  releaseId: string,
  action: "flag" | "resume",
) {
  const { jobHistory, changeJobCompatibility } =
    await import("../src/services/source-releases");
  const versions = await Effect.runPromise(jobHistory(ownerId, target));
  const selected = versions.find((version) => version.releaseId === releaseId);
  assert.ok(selected?.compatibility);
  await Effect.runPromise(
    changeJobCompatibility(ownerId, {
      ...selected.compatibility.target,
      action,
    }),
  );
}

function launchWorker(
  hostId: string,
  redis: Awaited<ReturnType<typeof taskRedis>>,
) {
  const { host, port, password } = redis.connection;
  return fork(new URL("./task-worker.fixture.ts", import.meta.url), [hostId], {
    execArgv: ["--import", "./tests/server-only.mjs", "--import", "tsx"],
    env: {
      AUTH_TEST_DATABASE_URL: process.env.AUTH_TEST_DATABASE_URL,
      REDIS_HOST: host,
      REDIS_PORT: String(port),
      REDIS_PASSWORD: password,
      NODE_SIGNING_KEY: signingKey,
      API_BASE_URL: process.env.API_BASE_URL,
      NODE_ENV: "test",
    },
  });
}

async function untilReady(check: () => Promise<boolean>) {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail("Worker did not reach the expected state");
}

async function replica(
  cleanup: AsyncDisposableStack,
  hostId: string,
  redis: Awaited<ReturnType<typeof taskRedis>>,
) {
  const worker = launchWorker(hostId, redis);
  const exited = once(worker, "exit");
  async function crash() {
    if (worker.connected) worker.kill("SIGKILL");
    await exited;
  }
  cleanup.defer(crash);
  async function reply() {
    const [message] = await once(worker, "message", {
      signal: AbortSignal.timeout(45000),
    });
    return message;
  }
  assert.equal(await reply(), "ready");
  return {
    crash,
    async send(request: ReplicaRequest) {
      const response = reply();
      worker.send(request);
      const message = await response;
      assert.ok(!message.rejected, "Replica rejected the request");
      return message.result;
    },
  };
}

test("replicas share one run and an assignment replay cannot revoke the winner after restart", async (t) => {
  await using redis = await taskRedis();
  await redis.queue.pause();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published();
  await using cleanup = new AsyncDisposableStack();
  const launch = () => replica(cleanup, node.hostId, redis);
  const [first, second] = await Promise.all([launch(), launch()]);
  const request = { ownerId, submit: input };
  const [receipt, duplicate] = await Promise.all([
    first.send(request),
    second.send(request),
  ]);
  assert.equal(receipt.state, "queued");
  assert.equal(receipt.version, 1);
  assert.deepEqual(duplicate, receipt);
  await untilReady(async () => !!(await redis.queue.getJob(receipt.id)));
  const notification = (await redis.queue.getJob(receipt.id))!.data;
  await Promise.all([
    first.send({ notification }),
    second.send({ notification }),
  ]);
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 1);
  const [vm] = node.vms.values();
  assert.ok(vm);
  const { bootId, credentialId, ...command } = vm;
  assert.equal(command.release?.id, releaseId);

  await first.crash();
  const { accountPlan } = await import("../src/services/account");
  const balance = async () =>
    (await Effect.runPromise(accountPlan(ownerId))).balance;
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 150_000_000,
    availableMilliCuMs: 719_850_000_000,
  });
  const restarted = await launch();
  await restarted.send({ notification });
  await restarted.send({ guest: { command, bootId, credentialId } });
  assert.deepEqual(await restarted.send(request), {
    ...receipt,
    state: "running",
  });
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const history = () =>
    database.transaction((tx) => recentTaskRuns(tx, { ownerId, ...input }));
  const [active] = await history();
  assert.equal(active?.status, "running");
  assert.equal(active.accessRevoked, false);
  node.elapsed = (scope) => (scope.action === "stop" ? 14401 : 7200);
  node.loseStop = true;
  node.output = '{"answer":42}';
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb((execution->>'heartbeatAt')::bigint - 10500))
     WHERE "requestId"=$1`,
    [receipt.id],
  );
  const reconcile = () =>
    Promise.all([
      second.send({ reconcile: true }),
      restarted.send({ reconcile: true }),
    ]);
  await reconcile();
  await reconcile();
  assert.equal(node.vms.size, 0);
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 146_400_000,
    availableMilliCuMs: 719_850_000_000,
  });
  node.loseStop = false;
  await reconcile();
  await reconcile();
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 0,
    availableMilliCuMs: 719_992_799_500,
  });
  const { readTaskResult } = await import("../src/services/task-result");
  assert.equal(
    await Effect.runPromise(readTaskResult(ownerId, receipt.id)),
    node.output,
  );
  assert.deepEqual(await second.send(request), {
    ...receipt,
    state: "terminal",
  });
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 0);
  const completed = await history();
  assert.equal(completed.length, 1);
  assert.deepEqual(
    completed[0]!.attempts.map((a) => [a.number, a.outcome]),
    [[1, "succeeded"]],
  );
  const usage = await db.query(
    'SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1',
    [ownerId],
  );
  const runningMs = node.durations.get(command.executionId);
  assert.ok(runningMs);
  assert.equal(Number(usage.rows[0].usedMilliCuMs), runningMs * 500);
});

test("PostgreSQL rebuilds a lost intent and replaces a lost BullMQ delivery after restart", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const worker = () => launchWorker(node.hostId, redis);
  await redis.queue.pause();
  const { ownerId, input } = await published();
  const { id } = await Effect.runPromise(submitTask(ownerId, input));
  await db.query('DELETE FROM "TaskRunOutbox" WHERE "runId"=$1', [id]);
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const originalWorker = worker();
  try {
    await untilReady(async () => (await redis.queue.getWaitingCount()) === 1);
  } finally {
    const exited = once(originalWorker, "exit");
    originalWorker.kill();
    await exited;
  }
  const first = await redis.queue.getWaiting();
  assert.equal(first.length, 1);
  assert.match(first[0]!.data, /^[a-f0-9-]{36}$/);
  await redis.queue.obliterate({ force: true });
  await redis.queue.pause();
  await db.query('UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1', [
    id,
  ]);
  const recovered = worker();
  try {
    await untilReady(async () => (await redis.queue.getWaitingCount()) === 1);
    const next = await redis.queue.getWaiting();
    assert.notEqual(next[0]!.data, first[0]!.data);
    await redis.queue.add("dispatch", first[0]!.data);
    await redis.queue.add("dispatch", next[0]!.data);
    await redis.queue.resume();
    await untilReady(
      async () =>
        node.tickets.length === 1 &&
        (await redis.queue.getActiveCount()) === 0 &&
        (await redis.queue.getWaitingCount()) === 0,
    );
    await publish();
    assert.equal(node.vms.size, 1);
    assert.equal(node.tickets.length, 1);
    assert.equal(
      (await Effect.runPromise(submitTask(ownerId, input))).state,
      "running",
    );
  } finally {
    const exited = once(recovered, "exit");
    recovered.kill();
    await exited;
  }
  // The worker that knew the plaintext credential is gone. A new
  // coordinator can collect the existing guest's output without reissuing it.
  node.output = '{"answer":42}';
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb((execution->>'heartbeatAt')::bigint - 10500))
     WHERE "requestId"=$1`,
    [id],
  );
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  const { readTaskResult } = await import("../src/services/task-result");
  assert.equal(
    await Effect.runPromise(readTaskResult(ownerId, id)),
    node.output,
  );
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 0);
});

test("delayed notifications cannot claim, concurrent deliveries create one pinned VM", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask } = await import("../src/services/bounded-executions");
  async function dispatchId() {
    await db.query(
      'UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1',
      [run.id],
    );
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const result = await db.query(
      'SELECT "notificationId" FROM "TaskRunOutbox" WHERE "runId"=$1',
      [run.id],
    );
    return result.rows[0].notificationId;
  }
  const stale = await dispatchId();
  const current = await dispatchId();
  // A paused worker can leave a notification in Redis across multiple sweeps.
  // On restart it must find one usable job without losing its queue position.
  const waiting = await redis.queue.getWaiting();
  const pending = waiting.filter((job) => job.id === run.id);
  assert.deepEqual(
    pending.map((job) => job.data),
    [current],
  );
  await Effect.runPromise(dispatchTask(stale));
  assert.equal(node.vms.size, 0);
  await Promise.all([
    Effect.runPromise(dispatchTask(pending[0]!.data)),
    Effect.runPromise(dispatchTask(current)),
  ]);
  assert.equal(node.vms.size, 1);
  const [guest] = node.vms.values();
  assert.equal(guest?.release?.id, releaseId);
  assert.equal(guest?.requestId, run.id);
  assert.equal(guest?.workload, "task-attempt");
  assert.equal(guest?.release?.port, undefined);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "running",
  );
  assert.ok(guest);
  const { openTaskGuest, submitTaskResult } =
    await import("../src/services/task-broker");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const grant = { ...guest };
  const { bootId, credentialId, ...command } = grant;
  const attempt = { command, bootId, credentialId };
  const open = (scope = attempt) => Effect.runPromise(openTaskGuest(scope));
  await assert.rejects(
    open({ ...attempt, command: { ...command, generation: 2 } }),
  );
  assert.equal(node.tickets.length, 1);
  const ticket = node.tickets[0]!;
  assert.deepEqual(ticket.payload, { name: "Asha" });
  await assert.rejects(open());
  const submit = (token: string, scope = attempt) =>
    Effect.runPromise(
      submitTaskResult(scope, token + '\n{"message":"Hello, Asha!"}'),
    );
  await assert.rejects(submit("0".repeat(64)));
  await assert.rejects(
    submit(ticket.token, { ...attempt, bootId: crypto.randomUUID() }),
  );
  await assert.rejects(
    submit(ticket.token, {
      ...attempt,
      command: { ...command, generation: 2 },
    }),
  );
  await assert.rejects(
    submit(ticket.token, {
      ...attempt,
      command: { ...command, leaseExpiresAt: command.leaseExpiresAt + 1 },
    }),
  );
  await assert.rejects(
    Effect.runPromise(
      submitTaskResult(
        attempt,
        ticket.token + "\n" + JSON.stringify("é".repeat(500000)),
      ),
    ),
  );
  const { readTaskResult } = await import("../src/services/task-result");
  const read = (owner = ownerId) =>
    Effect.runPromise(readTaskResult(owner, run.id));
  // A valid token and matching command cannot outlive the database heartbeat.
  const saved = await db.query(
    `SELECT execution->>'heartbeatAt' AS beat FROM "ResourceStarts" WHERE "requestId"=$1`,
    [run.id],
  );
  const setHeartbeat = (ms: number) =>
    db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb($1::bigint)) WHERE "requestId"=$2`,
      [ms, run.id],
    );
  const heartbeat = Number(saved.rows[0].beat);
  await setHeartbeat(heartbeat - 31000);
  await assert.rejects(submit(ticket.token));
  await setHeartbeat(heartbeat);
  await submit(ticket.token);
  // A stale Cancel button cannot erase a success that already committed,
  // even while the node is still preparing the cleanup receipt.
  const { cancelTask } = await import("../src/services/task-cancellation");
  await Effect.runPromise(cancelTask(ownerId, { runId: run.id }));
  await assert.rejects(read());
  await assert.rejects(submit(ticket.token));
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "terminal",
  );
  assert.equal(await read(), '{"message":"Hello, Asha!"}');
  await assert.rejects(read("another-owner"));
  await assert.rejects(
    db.query('UPDATE "TaskResults" SET result=\'false\' WHERE "runId"=$1', [
      run.id,
    ]),
    /immutable/,
  );
  await assert.rejects(
    db.query('DELETE FROM "TaskResults" WHERE "runId"=$1', [run.id]),
    /retention/,
  );
  const usage = await db.query(
    `SELECT "usedMilliCuMs"::bigint AS charged,(execution->>'runningMs')::bigint*500 AS expected
    FROM "MonthlyComputeGrants" JOIN "ResourceStarts" USING ("ownerId")
    WHERE "requestId"=$1`,
    [run.id],
  );
  assert.ok(Number(usage.rows[0].charged) > 0);
  assert.equal(usage.rows[0].charged, usage.rows[0].expected);
  await assert.rejects(submit(ticket.token));
});

test("publication fences a racing dispatch and fresh deliveries after allowance restoration", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const job = await published();
  const { ownerId, input, target } = job;
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask } = await import("../src/services/bounded-executions");
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const notification = async () => {
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    return (await redis.queue.getJob(run.id))!.data;
  };
  const original = await notification();
  const next = await stageJobRelease(job);
  let delivery: Promise<void> | undefined;
  await next.publish(() => {
    // Start the claim while the publication still owns the project lock.
    delivery = Effect.runPromise(dispatchTask(original));
  });
  await delivery;
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 0);

  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"=$1`,
    [ownerId],
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [ownerId],
  );
  await db.query('UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1', [
    run.id,
  ]);
  const renewed = await notification();
  assert.notEqual(renewed, original);
  await Promise.all(
    [original, renewed, renewed].map((id) =>
      Effect.runPromise(dispatchTask(id)),
    ),
  );
  const [held] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...target }),
  );
  assert.equal(held?.retryHold, "compatibility");
  assert.equal(held.heldByVersion, 2);
  assert.equal(held.version, 1);
  assert.deepEqual(held.attempts, []);
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 0);
  // Keep this held intent out of later tests' bounded delivery batches.
  const { cancelTask } = await import("../src/services/task-cancellation");
  await Effect.runPromise(cancelTask(ownerId, { runId: run.id }));
});

test("a late startup receipt cannot assign a cancelled task to its guest", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const status = async () => {
    const [current] = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    return current?.status;
  };

  // The node has started a guest, but the worker has not seen its receipt.
  let reportStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    reportStarted = resolve;
  });
  let sendReply!: () => void;
  const reply = new Promise<void>((resolve) => {
    sendReply = resolve;
  });
  node.beforeStartReply = () => {
    reportStarted();
    return reply;
  };
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const notification = (await redis.queue.getJob(run.id))!.data;
  const delivery = Effect.runPromise(dispatchTask(notification));
  try {
    await Promise.race([started, delivery]);
    assert.equal(node.vms.size, 1);
    assert.equal(await status(), "starting");
    await Effect.runPromise(cancelTask(ownerId, { runId: run.id }));
    assert.equal(await status(), "cancelling");
    await Effect.runPromise(reconcileExecutions());
    assert.equal(node.vms.size, 0);
    assert.equal(await status(), "cancelled");
  } finally {
    sendReply();
    await delivery;
  }
  await Effect.runPromise(dispatchTask(notification));
  assert.equal(node.tickets.length, 0);
  assert.equal(node.vms.size, 0);
  assert.equal(await status(), "cancelled");
});

async function startGuest(
  node: Awaited<ReturnType<typeof machine>>,
  redis: Awaited<ReturnType<typeof taskRedis>> | undefined,
  hooks?: { onCancel: object },
  retry?: { safe: true; maxAdditionalAttempts: number },
) {
  const job = await published(undefined, 256000, undefined, 900, retry, hooks);
  const { ownerId, input } = job;
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask } = await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const run = await Effect.runPromise(submitTask(ownerId, input));
  let dispatch;
  if (redis) {
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const notification = (await redis.queue.getJob(run.id))!.data;
    dispatch = () => Effect.runPromise(dispatchTask(notification));
    await dispatch();
  } else {
    dispatch = await deliverRun(run.id);
  }
  const vm = [...node.vms.values()].find((item) => item.requestId === run.id);
  assert.ok(vm);
  const { bootId, credentialId, ...command } = vm;
  const guest = { command, bootId, credentialId };
  const ticket = node.tickets.at(-1);
  return {
    job,
    guest,
    command,
    dispatch,
    report(output: string) {
      assert.ok(ticket);
      return Effect.runPromise(
        submitTaskResult(guest, ticket.token + "\n" + output),
      );
    },
    async status() {
      const [current] = await database.transaction((tx) =>
        recentTaskRuns(tx, { ownerId, ...input }),
      );
      assert.ok(current);
      return current;
    },
  };
}

test("a funded upgrade renews an active task without repeating its assignment or changing its deadline", async (t) => {
  const node = await machine(t);
  const task = await startGuest(node, undefined);
  const { ownerId } = task.job;
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputeUpgrade } =
    await import("../src/services/compute-purchases");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const before = await Effect.runPromise(accountPlan(ownerId));
  await Effect.runPromise(
    applyVerifiedComputeUpgrade({
      ownerId,
      monthStart: before.monthStart,
      plan: "Starter",
      includedMilliCuMs: 1100 * 3600000000,
    }),
  );
  await Effect.runPromise(reconcileExecutions("cleanupOnly"));
  assert.equal((await task.status()).status, "running");

  // Reach renewal with recent liveness. The broker returns the result on
  // that lease, using the only ticket issued at the start of this attempt.
  const sweep = () => Effect.runPromise(reconcileExecutions());
  await delay(16000);
  await sweep();
  await delay(14100);
  node.output = "42";
  await Promise.all([sweep(), sweep()]);
  await assert.rejects(task.report("99"));
  await sweep();
  await task.dispatch();
  const done = await task.status();
  assert.equal(done.status, "succeeded");
  assert.equal(done.attempts.length, 1);
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 0);
  const stopped = JSON.parse(node.lastStop!.report).scope;
  assert.equal(stopped.executionId, task.command.executionId);
  assert.equal(stopped.expiresAt, task.command.expiresAt);
  assert.ok(stopped.leaseExpiresAt >= task.command.leaseExpiresAt + 30000);
  assert.equal(stopped.logBytes, task.command.logBytes);
});

test("a downgrade still fences the issued paid task and cannot repeat its guest assignment", async (t) => {
  const node = await machine(t);
  const { ownerId, input } = await published();
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { database } = await import("@repo/database");
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const replay = await deliverRun(run.id);
  assert.equal(node.vms.size, 1);
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  await Effect.runPromise(reconcileExecutions("cleanupOnly"));
  await replay();
  const [saved] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.equal(saved?.status, "interrupted");
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 1);
});

test("exhaustion fences active tasks and holds only declared safe retries after cleanup", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const cleanup = () => Effect.runPromise(reconcileExecutions("cleanupOnly"));
  for (const safe of [false, true]) {
    const retry = safe
      ? { safe: true as const, maxAdditionalAttempts: 1 }
      : undefined;
    const task = await startGuest(node, redis, undefined, retry);
    const { ownerId, input } = task.job;
    const { rows } = await db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
       WHERE "ownerId"=$1 RETURNING clock_timestamp() AS exhausted`,
      [ownerId],
    );
    node.loseStop = true;
    await cleanup();
    const held = await task.status();
    assert.equal(held.accessRevoked, true);
    assert.equal(held.attempts[0]?.finishedAt, null);
    await assert.rejects(task.report("42"));
    const first = JSON.parse(node.lastStop!.report).scope;
    const after = await db.query("SELECT clock_timestamp() AS observed");
    assert.ok(first.taskGraceUntil >= rows[0].exhausted.getTime() + 30_000);
    assert.ok(
      first.taskGraceUntil <= after.rows[0].observed.getTime() + 30_000,
    );
    node.loseStop = false;
    await Promise.all([cleanup(), cleanup()]);
    const settled = await task.status();
    assert.equal(settled.attempts.length, 1);
    assert.equal(settled.attempts[0]?.outcome, "interrupted");
    assert.equal(settled.attempts[0]?.decision, safe ? "retry" : "off");
    assert.equal(settled.retryHold, safe ? "allowance" : null);
    const replay = await Effect.runPromise(submitTask(ownerId, input));
    assert.equal(replay.state, safe ? "queued" : "terminal");
    assert.equal(node.vms.size, 0);

    await db.query(
      'UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000 WHERE "ownerId"=$1',
      [ownerId],
    );
    await task.dispatch();
    assert.equal(node.vms.size, 0);
    const retryAt = settled.attempts[0]?.retryAt;
    if (retryAt)
      await delay(Math.max(0, Date.parse(retryAt) - Date.now()) + 25);
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const notification = (await redis.queue.getJob(replay.id))!.data;
    const deliver = () => Effect.runPromise(dispatchTask(notification));
    await Promise.all([deliver(), deliver()]);
    const restored = await task.status();
    assert.deepEqual(restored.deadline, settled.deadline);
    assert.equal(restored.attempts.length, safe ? 2 : 1);
    assert.equal(node.vms.size, safe ? 1 : 0);
    if (safe) {
      const [next] = node.vms.values();
      assert.equal(next!.release?.id, task.job.releaseId);
      assert.notEqual(next!.executionId, task.command.executionId);
    } else {
      assert.equal(restored.status, "interrupted");
    }
  }
});

test("a previous replica cannot submit child work for a resumed parent", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const task = await startGuest(node, redis);
  const { ownerId, target } = task.job;
  const runId = task.command.requestId;
  const other = await published(ownerId, 256000, target);
  await db.query('UPDATE "ProjectServices" SET "jobSettings"=$1 WHERE id=$2', [
    {
      scope: other.settingsScope,
      consumers: [target.serviceId],
      overrides: [],
      revision: crypto.randomUUID(),
    },
    other.target.serviceId,
  ]);
  const { submitChildTask } = await import("../src/services/task-submission");
  const child = (guest: typeof task.guest, idempotencyKey: string) =>
    Effect.runPromise(
      submitChildTask(guest, other.target.serviceId, {
        taskId: "greet",
        idempotencyKey,
        payload: null,
      }),
    );
  const receipt = await child(task.guest, "before");
  await task.report('wait:1:{"page":2}');
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  await Effect.runPromise(reconcileExecutions());
  await delay(1050);
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(runId))!.data),
  );
  const [vm] = node.vms.values();
  assert.ok(vm);
  const { bootId, credentialId, ...command } = vm;
  assert.ok(command.generation > task.command.generation);
  const resumed = { command, bootId, credentialId };
  await assert.rejects(child(task.guest, "after"), { reason: "scope" });
  await assert.rejects(child(task.guest, "before"), { reason: "scope" });
  await assert.rejects(
    child(
      {
        ...resumed,
        command: { ...command, generation: task.command.generation },
      },
      "after",
    ),
    { reason: "scope" },
  );
  assert.deepEqual(await child(resumed, "before"), receipt);
  const next = await child(resumed, "after");
  assert.notEqual(next.id, receipt.id);
  const { cancelTask } = await import("../src/services/task-cancellation");
  for (const id of [receipt.id, next.id, runId]) {
    await Effect.runPromise(cancelTask(ownerId, { runId: id }));
  }
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
});

test("a guest running alone at publication can save a checkpoint but its resume is held", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const task = await startGuest(node, redis);
  const next = await stageJobRelease(task.job);
  await next.publish();
  const active = await task.status();
  assert.equal(active.status, "running");
  assert.equal(active.retryHold, null);

  await task.report('wait:1:{"page":2}');
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  await Effect.runPromise(reconcileExecutions());
  const waiting = await task.status();
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.retryHold, "compatibility");
  assert.equal(waiting.heldByVersion, 2);
  assert.equal(waiting.version, 1);
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 1);
  const { cancelTask } = await import("../src/services/task-cancellation");
  await Effect.runPromise(cancelTask(task.job.ownerId, { runId: waiting.id }));
  assert.equal((await task.status()).status, "cancelled");
});

test("cleanup after a lost start receipt never reports another start or assigns a task", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  node.dropReply = "start";
  const task = await startGuest(node, redis);
  assert.equal((await task.status()).status, "recovery");
  assert.equal(node.vms.size, 1);
  let duringStop: Awaited<ReturnType<typeof task.status>> | undefined;
  node.beforeStopReply = async () => {
    duringStop = await task.status();
  };
  await Effect.runPromise(reconcileExecutions());
  assert.equal(duringStop?.status, "finishing");
  assert.equal(duringStop.accessRevoked, true);
  await task.dispatch();
  assert.equal((await task.status()).status, "interrupted");
  assert.equal(node.tickets.length, 0);
  assert.equal(node.vms.size, 0);
});

test("a lost task heartbeat revokes access before the next worker can request a stop", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { openTaskGuest } = await import("../src/services/task-broker");
  const task = await startGuest(node, redis);
  assert.equal((await task.status()).accessRevoked, false);

  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',
      to_jsonb((execution->>'heartbeatAt')::bigint - 10500))
     WHERE "requestId"=$1`,
    [task.command.requestId],
  );
  node.dropReply = "heartbeat";
  await Effect.runPromise(reconcileExecutions());
  const held = await task.status();
  assert.equal(held.status, "recovery");
  assert.equal(held.accessRevoked, true);
  assert.equal(held.attempts[0]?.finishedAt, null);
  assert.equal(node.vms.size, 1);
  await assert.rejects(Effect.runPromise(openTaskGuest(task.guest)));
  await assert.rejects(task.report("42"));
  await task.dispatch();
  await Promise.all([
    Effect.runPromise(reconcileExecutions()),
    Effect.runPromise(reconcileExecutions()),
  ]);
  assert.equal((await task.status()).status, "interrupted");
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 0);
});

test("a stale assignment cannot accept a result or grant a retry before exact cleanup", async (t) => {
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { manageNode } = await import("../src/services/node-enrollment");
  const task = await startGuest(node, undefined, undefined, {
    safe: true,
    maxAdditionalAttempts: 1,
  });
  const { command, status, dispatch: replay } = task;
  const report = () => task.report("42");
  const setIssuer = (issuer: string) =>
    db.query(
      `UPDATE "ResourceStarts"
    SET execution=jsonb_set(execution,'{issuedNodeId}',to_jsonb($2::text))
    WHERE "requestId"=$1`,
      [command.requestId, issuer],
    );
  await setIssuer(crypto.randomUUID());
  await assert.rejects(report());
  await setIssuer(command.nodeId);
  await Effect.runPromise(
    manageNode(command.operatorId, {
      id: command.nodeId,
      revision: 1,
      action: "drain",
    }),
  );
  await assert.rejects(report());
  node.loseStop = true;
  const sweep = () => Effect.runPromise(reconcileExecutions("cleanupOnly"));
  await sweep();
  await replay();
  assert.equal((await status()).attempts[0]?.finishedAt, null);
  assert.equal((await status()).accessRevoked, true);
  assert.equal(node.tickets.length, 1);
  node.loseStop = false;
  await Promise.all([sweep(), sweep()]);
  const settled = await status();
  assert.equal(settled.attempts[0]?.decision, "retry");
  assert.equal(node.vms.size, 0);
  const spare = await machine(t);
  await delay(
    Math.max(0, Date.parse(settled.attempts[0]!.retryAt!) - Date.now()) + 25,
  );
  // The attempt ledger alone cannot authorize another guest if the
  // archived assignment no longer agrees with the signed cleanup.
  await setIssuer(crypto.randomUUID());
  const retryDelivery = await deliverRun(command.requestId);
  assert.equal(spare.vms.size, 0);
  assert.equal((await status()).attempts.length, 1);
  await setIssuer(command.nodeId);
  await retryDelivery();
  await replay();
  await assert.rejects(report());
  const [retry] = spare.vms.values();
  assert.equal(retry?.release?.id, task.job.releaseId);
  assert.notEqual(retry?.executionId, command.executionId);
  assert.equal(spare.vms.size, 1);
  assert.equal((await status()).attempts.length, 2);
  assert.deepEqual((await status()).deadline, settled.deadline);
  // The retry budget does not reset on a new host.
  await Effect.runPromise(
    manageNode(retry!.operatorId, {
      id: retry!.nodeId,
      revision: 1,
      action: "drain",
    }),
  );
  await sweep();
  const finished = await status();
  assert.equal(finished.attempts[1]?.decision, "exhausted");
  assert.equal(finished.status, "interrupted");
  assert.equal(spare.vms.size, 0);
});

test("revocation during a drain invalidates even a signed task stop in flight", async (t) => {
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { manageNode } = await import("../src/services/node-enrollment");
  const task = await startGuest(node, undefined);
  const { nodeId, operatorId } = task.command;
  await Effect.runPromise(
    manageNode(operatorId, { id: nodeId, revision: 1, action: "drain" }),
  );
  node.beforeStopReply = async () => {
    await Effect.runPromise(
      manageNode(operatorId, { id: nodeId, revision: 2, action: "revoke" }),
    );
  };
  await Effect.runPromise(reconcileExecutions("cleanupOnly"));
  assert.ok(node.lastStop);
  assert.equal(node.vms.size, 0);
  const spare = await machine(t);
  await task.dispatch();
  await Effect.runPromise(reconcileExecutions());
  await assert.rejects(task.report("42"));
  const held = await task.status();
  assert.equal(held.status, "recovery");
  assert.equal(held.accessRevoked, true);
  assert.equal(held.attempts[0]?.finishedAt, null);
  assert.equal(spare.vms.size, 0);
  assert.equal(spare.tickets.length, 0);
});

test("a revoked node loses task access but cannot certify its own cleanup", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { manageNode } = await import("../src/services/node-enrollment");
  const { reconcileExecutions, executionIncidents } =
    await import("../src/services/bounded-executions");
  const task = await startGuest(node, redis);
  const { command } = task;
  await Effect.runPromise(
    manageNode(command.operatorId, {
      id: command.nodeId,
      action: "revoke",
      revision: 1,
    }),
  );
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions("cleanupOnly"));
  await assert.rejects(task.report("42"));
  const held = await task.status();
  assert.equal(held.status, "recovery");
  assert.equal(held.accessRevoked, true);
  assert.equal(held.attempts[0]?.finishedAt, null);
  const incidents = await Effect.runPromise(
    executionIncidents(command.operatorId),
  );
  const incident = incidents.find(
    (item) => item.executionId === command.executionId,
  );
  assert.equal(incident?.reason, "Node revoked");
  assert.equal(incident.recoverable, false);
  assert.equal(node.vms.size, 1);
  assert.equal(node.lastStop, null);
});

test("a locked reservation cannot delay revocation for a different owner", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { manageNode } = await import("../src/services/node-enrollment");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const first = await startGuest(node, redis);
  const other = await startGuest(node, redis);
  await Effect.runPromise(
    manageNode(first.command.operatorId, {
      id: first.command.nodeId,
      action: "revoke",
      revision: 1,
    }),
  );
  await db.query("BEGIN");
  try {
    await db.query(
      'SELECT 1 FROM "ResourceStarts" WHERE "requestId"=$1 FOR UPDATE',
      [first.command.requestId],
    );
    const sweep = Effect.runPromise(reconcileExecutions());
    await Promise.race([sweep, delay(2000)]);
    assert.equal((await other.status()).accessRevoked, true);
  } finally {
    await db.query("ROLLBACK");
  }
  await Effect.runPromise(reconcileExecutions());
  assert.equal((await first.status()).accessRevoked, true);
  assert.equal(node.vms.size, 2);
});

test("incomplete release data during a stop keeps the task reservation held", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const task = await startGuest(node, redis);
  await task.report("42");
  const key = [task.command.ownerId, task.command.requestId];
  // Simulate a partial restore after the stop was sent. A signed receipt
  // cannot settle a task as an unmetered hardware check.
  node.beforeStopReply = async () => {
    await db.query(
      'UPDATE "ResourceStarts" SET release=NULL WHERE "ownerId"=$1 AND "requestId"=$2',
      key,
    );
  };
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  const reservation = await db.query(
    'SELECT state FROM "ResourceStarts" WHERE "ownerId"=$1 AND "requestId"=$2',
    key,
  );
  assert.equal(reservation.rows[0].state, "recovery");
  assert.equal((await task.status()).attempts[0]?.finishedAt, null);
});

test("an unrelated execution or another owner's receipt cannot release a task reservation", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const first = await startGuest(node, redis);
  const other = await startGuest(node, redis);
  await first.report("");

  // A restored record points to an absent VM. A genuine absence receipt
  // for it cannot establish that the originally issued guest stopped.
  const restoreId = (id: string) =>
    db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{executionId}',to_jsonb($1::text))
       WHERE "ownerId"=$2 AND "requestId"=$3`,
      [id, first.command.ownerId, first.command.requestId],
    );
  await restoreId(crypto.randomUUID());
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 2);
  assert.equal((await first.status()).attempts[0]?.finishedAt, null);
  await restoreId(first.command.executionId);
  await Effect.runPromise(reconcileExecutions());
  assert.deepEqual([...node.vms.keys()], [other.command.executionId]);
  await other.report("42");
  node.replayStop = true;
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 1);
  const { readTaskResult } = await import("../src/services/task-result");
  const read = () =>
    Effect.runPromise(
      readTaskResult(other.command.ownerId, other.command.requestId),
    );
  await assert.rejects(read());
  node.replayStop = false;
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  assert.equal(await read(), "42");
});

test("owner cancellation fences a running retryable task until signed cleanup", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(
    undefined,
    256000,
    undefined,
    900,
    {
      safe: true,
      maxAdditionalAttempts: 1,
    },
  );
  const { database } = await import("@repo/database");
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const status = async () => {
    const history = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    return history.find((record) => record.id === run.id)!;
  };
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const cancel = (owner = ownerId) =>
    Effect.runPromise(cancelTask(owner, { runId: run.id }));
  const reconcile = () => Effect.runPromise(reconcileExecutions());
  await publish();
  const original = (await redis.queue.getJob(run.id))!.data;
  await Effect.runPromise(dispatchTask(original));
  const [vm] = node.vms.values();
  assert.ok(vm);
  const { bootId, credentialId, ...command } = vm;
  const finish = (body: string) =>
    Effect.runPromise(
      submitTaskResult(
        { command, bootId, credentialId },
        node.tickets[0]!.token + "\n" + body,
      ),
    );
  await assert.rejects(cancel("other"));
  assert.equal((await status()).status, "running");
  await Promise.all([cancel(), cancel()]);
  assert.equal((await status()).status, "cancelling");
  await assert.rejects(
    db.query(
      'UPDATE "TaskRuns" SET "cancelRequestedAt"=NULL WHERE "runId"=$1',
      [run.id],
    ),
    /immutable/,
  );
  await assert.rejects(finish("42"));
  await assert.rejects(finish("wait:1:42"));
  assert.equal(node.vms.size, 1);
  node.loseStop = true;
  await reconcile();
  assert.equal(node.vms.size, 0);
  assert.equal((await status()).status, "recovery");
  await cancel();
  const next = await Effect.runPromise(
    submitTask(ownerId, {
      ...input,
      idempotencyKey: "next",
    }),
  );
  await publish();
  const pending = (await redis.queue.getJob(next.id))!.data;
  await Effect.runPromise(dispatchTask(pending));
  assert.equal(node.vms.size, 0);
  // A stale proof from a different stop command cannot close this hold.
  node.replayStop = true;
  await reconcile();
  assert.equal((await status()).status, "recovery");
  node.replayStop = false;
  node.loseStop = false;
  await Promise.all([reconcile(), reconcile()]);
  const final = await status();
  assert.equal(final.status, "cancelled");
  assert.equal(final.attempts[0]?.decision, "cancelled");
  await assert.rejects(Effect.runPromise(readTaskResult(ownerId, run.id)));
  await assert.rejects(finish("42"));
  await cancel();
  await publish();
  await Effect.runPromise(dispatchTask(original));
  assert.equal(node.tickets.length, 1);
  await Effect.runPromise(dispatchTask(pending));
  assert.equal(node.tickets.length, 2);
  assert.deepEqual(await status(), final);
  const usage = await db.query(
    'SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1',
    [ownerId],
  );
  assert.equal(
    Number(usage.rows[0].usedMilliCuMs),
    500 * node.durations.get(vm.executionId)!,
  );
});

test("a lost stop reply never grants another 30 seconds of task cancellation grace", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(run.id))!.data),
  );
  // Bracket the request with the same clock that issued the command.
  // The browser, worker and database need not agree to a millisecond.
  const databaseTime = async () => {
    const { rows } = await db.query<{ instant: Date }>(
      "SELECT clock_timestamp() AS instant",
    );
    return rows[0]!.instant.getTime();
  };
  const before = await databaseTime();
  await Effect.runPromise(cancelTask(ownerId, { runId: run.id }));
  const after = await databaseTime();
  node.loseStop = true;
  await Effect.runPromise(reconcileExecutions());
  const stopScope = () => JSON.parse(node.lastStop!.report).scope;
  const first = stopScope();
  assert.equal(first.action, "stop");
  assert.ok(first.taskGraceUntil >= before + 30_000);
  assert.ok(first.taskGraceUntil <= after + 30_000);
  await delay(25);
  await Effect.runPromise(cancelTask(ownerId, { runId: run.id }));
  node.loseStop = false;
  await Effect.runPromise(reconcileExecutions());
  const second = stopScope();
  assert.ok(second.sequence > first.sequence);
  assert.equal(second.taskGraceUntil, first.taskGraceUntil);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "terminal",
  );
});

test("confirmed failure schedules one durable retry, with fresh authority and one metered result", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published(
    undefined,
    256000,
    undefined,
    900,
    {
      safe: true,
      maxAdditionalAttempts: 1,
    },
  );
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const status = async () => {
    const [current] = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    assert.ok(current);
    return current;
  };
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const dispatch = (id: string) => Effect.runPromise(dispatchTask(id));
  const reconcile = () => Effect.runPromise(reconcileExecutions());
  function guest() {
    assert.equal(node.vms.size, 1);
    const [vm] = node.vms.values();
    assert.ok(vm);
    const { bootId, credentialId, ...command } = vm;
    return { command, bootId, credentialId };
  }
  const accepted = await status();
  await publish();
  const original = (await redis.queue.getJob(run.id))!.data;
  await dispatch(original);
  const first = guest();
  const report = (body: string) =>
    Effect.runPromise(
      submitTaskResult(first, node.tickets[0]!.token + "\n" + body),
    );
  await report("");
  node.loseStop = true;
  await reconcile();
  await publish();
  await dispatch(original);
  assert.equal((await status()).state, "running");
  assert.equal(node.tickets.length, 1);

  node.loseStop = false;
  await reconcile();
  const waiting = await status();
  assert.equal(waiting.state, "queued");
  assert.equal(waiting.attempts.length, 1);
  const failed = waiting.attempts[0]!;
  assert.equal(failed.outcome, "failed");
  assert.ok(failed.retryAt && failed.finishedAt);
  const wait = Date.parse(failed.retryAt) - Date.parse(failed.finishedAt);
  assert.ok(wait >= 0 && wait <= 5000);
  assert.equal(node.vms.size, 0);
  await assert.rejects(
    db.query('UPDATE "TaskRuns" SET "retryLimit"=3 WHERE "runId"=$1', [run.id]),
    /immutable/,
  );
  await assert.rejects(
    db.query(
      `UPDATE "TaskAttempts" SET "retryAt"="finishedAt" WHERE "runId"=$1`,
      [run.id],
    ),
    /immutable/,
  );
  await assert.rejects(
    db.query('DELETE FROM "TaskAttempts" WHERE "runId"=$1', [run.id]),
    /retention/,
  );

  // Destroy the transport and outbox while waiting. Neither loss can
  // redraw the jitter or authorize the old request.
  await redis.queue.obliterate({ force: true });
  await db.query('DELETE FROM "TaskRunOutbox" WHERE "runId"=$1', [run.id]);
  await publish();
  await dispatch(original);
  assert.deepEqual((await status()).attempts, waiting.attempts);
  await delay(Math.max(0, Date.parse(failed.retryAt) - Date.now()) + 10);
  await publish();
  const next = (await redis.queue.getJob(run.id))!.data;
  assert.notEqual(next, original);
  await changeCompatibility(ownerId, input, releaseId, "flag");
  await dispatch(next);
  assert.equal((await status()).retryHold, "compatibility");
  assert.equal(node.tickets.length, 1);
  await changeCompatibility(ownerId, input, releaseId, "resume");
  const previous = await db.query(
    `SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1`,
    [ownerId],
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
    [ownerId],
  );
  await dispatch(next);
  assert.equal((await status()).retryHold, "allowance");
  assert.deepEqual((await status()).attempts, waiting.attempts);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$2 WHERE "ownerId"=$1`,
    [ownerId, previous.rows[0].usedMilliCuMs],
  );
  assert.equal((await status()).retryHold, null);
  const prior = await db.query(
    `SELECT execution->'cleanupReceipt' AS proof FROM "ResourceStarts" WHERE "requestId"=$1`,
    [first.command.requestId],
  );
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution-'cleanupReceipt' WHERE "requestId"=$1`,
    [first.command.requestId],
  );
  await dispatch(next);
  assert.equal(node.vms.size, 0);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{cleanupReceipt}',$2::jsonb) WHERE "requestId"=$1`,
    [first.command.requestId, prior.rows[0].proof],
  );
  // Loss of verified capacity is a wait, not an additional attempt.
  await db.query(
    'INSERT INTO "NodeOccupancy" ("nodeId","cpuMillicores") VALUES ($1,$2)',
    [first.command.nodeId, node.evidence.cpuMillicores],
  );
  await dispatch(next);
  assert.deepEqual((await status()).attempts, waiting.attempts);
  assert.equal(node.vms.size, 0);
  await db.query('DELETE FROM "NodeOccupancy" WHERE "nodeId"=$1', [
    first.command.nodeId,
  ]);
  await Promise.all([dispatch(next), dispatch(next), dispatch(original)]);
  const second = guest();
  assert.equal(node.tickets.length, 2);
  assert.notEqual(first.command.requestId, second.command.requestId);
  assert.ok(second.command.generation > first.command.generation);
  assert.equal(second.command.release?.id, releaseId);
  assert.equal(second.command.cpuMillicores, 500);
  assert.equal(second.command.memoryBytes, 256000000);
  assert.equal(second.command.storageBytes, 256000000);
  assert.deepEqual(node.tickets[1]!.payload, { name: "Asha" });
  await assert.rejects(report("false"));
  await Effect.runPromise(
    submitTaskResult(second, node.tickets[1]!.token + "\n42"),
  );
  node.replayStop = true;
  await reconcile();
  assert.equal(node.vms.size, 1);
  assert.equal((await status()).state, "running");
  await assert.rejects(Effect.runPromise(readTaskResult(ownerId, run.id)));
  node.replayStop = false;
  await reconcile();
  await publish();
  await dispatch(next);
  const done = await status();
  assert.equal(done.id, run.id);
  assert.deepEqual(done.deadline, accepted.deadline);
  assert.equal(done.status, "succeeded");
  assert.deepEqual(
    done.attempts.map((attempt) => attempt.outcome),
    ["failed", "succeeded"],
  );
  assert.equal(await Effect.runPromise(readTaskResult(ownerId, run.id)), "42");
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 2);
  const usage = await db.query(
    `SELECT "usedMilliCuMs" AS charged, sum((execution->>'runningMs')::bigint)*500 AS expected
      FROM "MonthlyComputeGrants" JOIN "ResourceStarts" USING ("ownerId")
      WHERE "ownerId"=$1 AND workload='task-attempt' AND state='released' GROUP BY "usedMilliCuMs"`,
    [ownerId],
  );
  assert.ok(Number(usage.rows[0].charged) > 0);
  assert.equal(usage.rows[0].charged, usage.rows[0].expected);
});

test("a terminal failure gives one bounded hook fresh authority and never recursively retries", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published(
    undefined,
    256000,
    undefined,
    900,
    0,
    { onFailure: {} },
  );
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const status = async () => {
    const [current] = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    assert.ok(current);
    return current;
  };
  const notify = async () => {
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const job = await redis.queue.getJob(run.id);
    await job?.remove();
    return job?.data;
  };
  const dispatch = (id: string) => Effect.runPromise(dispatchTask(id));
  const clean = () => Effect.runPromise(reconcileExecutions());
  function guest() {
    assert.equal(node.vms.size, 1);
    const [vm] = node.vms.values();
    assert.ok(vm);
    const { bootId, credentialId, ...command } = vm;
    return { bootId, credentialId, command };
  }
  const original = await notify();
  await dispatch(original);
  const first = guest();
  const report = (
    target: ReturnType<typeof guest>,
    index: number,
    result = "",
  ) =>
    Effect.runPromise(
      submitTaskResult(target, node.tickets[index]!.token + "\n" + result),
    );
  await report(first, 0);
  node.loseStop = true;
  await clean();
  assert.equal(await notify(), undefined);
  // A restored pre-claim intent must neither block mandatory settlement
  // nor authorize the hook under the old notification.
  await db.query(
    `INSERT INTO "TaskRunOutbox" ("ownerId","runId","notificationId","dueAt")
    VALUES ($1,$2,$3,now()+interval '30 seconds')`,
    [ownerId, run.id, original],
  );
  node.loseStop = false;
  await Promise.all([clean(), clean()]);
  assert.equal((await status()).status, "failed");
  assert.equal((await status()).hookState, "queued");
  await dispatch(original);
  assert.equal(node.vms.size, 0);
  await db.query('DELETE FROM "TaskRunOutbox" WHERE "runId"=$1', [run.id]);
  const next = await notify();
  assert.ok(next);
  await Promise.all([dispatch(original), dispatch(next), dispatch(next)]);
  const hook = guest();
  assert.equal(hook.command.workload, "customer-hook-attempt");
  assert.equal(hook.command.release?.id, releaseId);
  assert.equal(hook.command.expiresAt - hook.command.issuedAt, 30000);
  assert.notEqual(hook.command.requestId, run.id);
  assert.notEqual(hook.command.executionId, first.command.executionId);
  assert.notEqual(hook.credentialId, first.credentialId);
  assert.equal(node.tickets.length, 2);
  assert.equal(node.tickets[1]?.hook, "onFailure");
  assert.equal(node.tickets[1]?.runId, run.id);
  await assert.rejects(report(first, 0));
  await assert.rejects(report(hook, 0));
  await assert.rejects(report(hook, 1, "wait:1:42"));
  await assert.rejects(report(hook, 1, "42"));
  await report(hook, 1);
  await Promise.all([clean(), clean()]);
  await dispatch(next);
  assert.equal(await notify(), undefined);
  assert.equal(node.vms.size, 0);
  assert.equal((await status()).status, "failed");
  assert.equal((await status()).hookState, "failed");
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "terminal",
  );
  const usage = await db.query(
    'SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1',
    [ownerId],
  );
  assert.equal(
    Number(usage.rows[0].usedMilliCuMs),
    500 *
      (node.durations.get(first.command.executionId)! +
        node.durations.get(hook.command.executionId)!),
  );
});

test("a safe Starter cancellation hook retries only after cleanup, for three attempts in total", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published(
    undefined,
    256000,
    undefined,
    900,
    0,
    {
      onCancel: { retry: { safe: true, maxAdditionalAttempts: 2 } },
      onFailure: {},
    },
  );
  await assert.rejects(Effect.runPromise(submitTask(ownerId, input)), {
    reason: "size",
  });
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  const { database } = await import("@repo/database");
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { id: runId } = await Effect.runPromise(submitTask(ownerId, input));
  const cancel = () => Effect.runPromise(cancelTask(ownerId, { runId }));
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const clean = () => Effect.runPromise(reconcileExecutions());
  const status = async () => {
    const [current] = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    assert.ok(current);
    return current;
  };
  await Promise.all([cancel(), cancel()]);
  for (let number = 1; number <= 3; number++) {
    await publish();
    const job = await redis.queue.getJob(runId);
    assert.ok(job);
    const dispatch = () => Effect.runPromise(dispatchTask(job.data));
    await job.remove();
    node.loseAssignment = number === 1;
    await Promise.all([dispatch(), dispatch()]);
    assert.equal(node.vms.size, 1);
    const [guest] = node.vms.values();
    assert.ok(guest);
    assert.equal(guest.release?.id, releaseId);
    assert.equal(guest.workload, "customer-hook-attempt");
    assert.equal(guest.expiresAt - guest.issuedAt, 60000);
    assert.equal(node.tickets.length, number);
    const ticket = node.tickets.at(-1)!;
    assert.equal(ticket.hook, "onCancel");
    assert.equal(ticket.checkpoint, undefined);
    const { bootId, credentialId, ...command } = guest;
    const fail = () =>
      Effect.runPromise(
        submitTaskResult(
          { bootId, credentialId, command },
          ticket.token + "\n",
        ),
      );
    if (number === 1) {
      await assert.rejects(fail());
      node.loseStop = true;
      await clean();
      assert.equal((await status()).hookState, "recovery");
      await publish();
      assert.equal(await redis.queue.getJob(runId), undefined);
      node.loseStop = false;
    } else {
      await fail();
    }
    await clean();
    await assert.rejects(fail());
    await cancel();
    const saved = await status();
    assert.equal(saved.status, "cancelled");
    assert.deepEqual(saved.attempts, []);
    assert.equal(saved.hookAttempts.length, number);
    const latest = saved.hookAttempts.at(-1)!;
    assert.equal(latest.number, number);
    if (number < 3) {
      assert.ok(latest.retryAt && latest.finishedAt);
      const due = Date.parse(latest.retryAt);
      assert.ok(due >= Date.parse(latest.finishedAt));
      assert.ok(
        due - Date.parse(latest.finishedAt) <= (number === 1 ? 5000 : 10000),
      );
      await db.query('DELETE FROM "TaskRunOutbox" WHERE "runId"=$1', [runId]);
      await dispatch();
      assert.equal(node.vms.size, 0);
      await delay(Math.max(0, due - Date.now()) + 10);
    } else {
      assert.equal(latest.decision, "exhausted");
      assert.equal(saved.hookState, "failed");
    }
  }
  await publish();
  assert.equal(await redis.queue.getJob(runId), undefined);
  assert.equal(node.vms.size, 0);
});

test("exhaustion interrupts a running hook without repeating the cancelled task", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const task = await startGuest(node, redis, { onCancel: {} });
  const { ownerId, requestId: runId } = task.command;
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const cleanup = () => Effect.runPromise(reconcileExecutions("cleanupOnly"));
  await Effect.runPromise(cancelTask(ownerId, { runId }));
  await cleanup();
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const notification = (await redis.queue.getJob(runId))!.data;
  await Effect.runPromise(dispatchTask(notification));
  assert.equal([...node.vms.values()][0]?.workload, "customer-hook-attempt");

  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
     WHERE "ownerId"=$1`,
    [ownerId],
  );
  await Promise.all([cleanup(), cleanup()]);
  await Effect.runPromise(dispatchTask(notification));
  const current = await task.status();
  assert.equal(current.status, "cancelled");
  assert.equal(current.hookState, "interrupted");
  assert.equal(current.hookAttempts[0]?.decision, "off");
  assert.equal(node.tickets.length, 2);
  assert.equal(node.vms.size, 0);
});

test("a running cancellation keeps the Free slot through hook cleanup across projects", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const task = await startGuest(node, redis, { onCancel: {} });
  const { ownerId, requestId: runId } = task.command;
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const clean = () => Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(cancelTask(ownerId, { runId }));
  await assert.rejects(task.report("42"));
  await clean();
  await publish();
  const dispatch = async (id: string) => {
    const job = await redis.queue.getJob(id);
    assert.ok(job);
    await Effect.runPromise(dispatchTask(job.data));
  };
  await dispatch(runId);
  const [vm] = node.vms.values();
  assert.ok(vm);
  assert.equal(vm.workload, "customer-hook-attempt");
  assert.equal((await task.status()).status, "cancelled");
  const other = await published(ownerId);
  const sibling = await Effect.runPromise(submitTask(ownerId, other.input));
  await publish();
  await dispatch(sibling.id);
  assert.equal(node.tickets.length, 2);
  const { bootId, credentialId, ...command } = vm;
  await Effect.runPromise(
    submitTaskResult(
      { bootId, credentialId, command },
      node.tickets[1]!.token + "\nnull",
    ),
  );
  node.loseStop = true;
  await clean();
  await dispatch(sibling.id);
  assert.equal(node.vms.size, 0);
  assert.equal((await task.status()).hookState, "recovery");
  // If the worker died before recording the lost reply, the stop would
  // still be pending. The owner must see recovery once confirmation is overdue.
  const key = [ownerId, command.requestId];
  const original = await db.query(
    'SELECT execution FROM "ResourceStarts" WHERE "ownerId"=$1 AND "requestId"=$2',
    key,
  );
  const saveExecution = (execution: unknown) =>
    db.query(
      'UPDATE "ResourceStarts" SET execution=$3 WHERE "ownerId"=$1 AND "requestId"=$2',
      [...key, execution],
    );
  const stop = original.rows[0].execution;
  try {
    await saveExecution({ ...stop, pending: true });
    assert.equal((await task.status()).hookState, "finishing");
    const overdueAt = stop.operationAt - 60_000;
    await saveExecution({
      ...stop,
      pending: true,
      operationAt: overdueAt,
      taskGraceUntil: overdueAt,
    });
    const overdue = await task.status();
    assert.equal(overdue.status, "cancelled");
    assert.equal(overdue.hookState, "recovery");
    assert.equal(overdue.hookAttempts[0]?.finishedAt, null);
  } finally {
    await saveExecution(stop);
  }
  node.loseStop = false;
  await clean();
  await dispatch(sibling.id);
  assert.equal(node.tickets.length, 3);
  assert.equal([...node.vms.values()][0]?.requestId, sibling.id);
  const saved = await task.status();
  assert.equal(saved.status, "cancelled");
  assert.equal(saved.hookState, "succeeded");
  assert.equal(saved.attempts.length, 1);
  assert.equal(saved.hookAttempts.length, 1);
  await assert.rejects(Effect.runPromise(readTaskResult(ownerId, runId)));
  await Effect.runPromise(cancelTask(ownerId, { runId: sibling.id }));
  await clean();
  assert.equal(node.vms.size, 0);
});

test("a Pro task retry policy cannot replay an interrupted cancellation hook", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(
    undefined,
    256000,
    undefined,
    900,
    { safe: true, maxAdditionalAttempts: 2 },
    { onCancel: {} },
  );
  await db.query(`UPDATE "UserAccounts" SET plan='Pro' WHERE "ownerId"=$1`, [
    ownerId,
  ]);
  await db.query(`UPDATE "ProjectServices" SET "hookHardware"=$2 WHERE id=$1`, [
    input.serviceId,
    {
      catalogVersion: "2026-11-07.3",
      profileId: "small-512",
      cpuMillicores: 500,
      memoryBytes: 512000000,
      storageBytes: 1000000000,
      milliCu: 500,
    },
  ]);
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { cancelTask } = await import("../src/services/task-cancellation");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { id: runId } = await Effect.runPromise(submitTask(ownerId, input));
  await db.query(
    'UPDATE "ProjectServices" SET "hookHardware"=NULL WHERE id=$1',
    [input.serviceId],
  );
  await Effect.runPromise(cancelTask(ownerId, { runId }));
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const job = await redis.queue.getJob(runId);
  assert.ok(job);
  node.loseAssignment = true;
  await Effect.runPromise(dispatchTask(job.data));
  const [guest] = node.vms.values();
  assert.ok(guest);
  assert.equal(guest.expiresAt - guest.issuedAt, 300000);
  assert.equal(guest.memoryBytes, 512000000);
  assert.equal(guest.storageBytes, 1000000000);
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(dispatchTask(job.data));
  const [saved] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.equal(saved?.status, "cancelled");
  assert.equal(saved.hookState, "interrupted");
  assert.equal(saved.hookAttempts[0]?.decision, "off");
  assert.equal(node.tickets.length, 1);
  assert.equal(node.vms.size, 0);
});

test("owner inspection refuses a damaged, noncanonical persisted checkpoint", async (t) => {
  const node = await machine(t);
  const task = await startGuest(node, undefined);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { readTaskResult } = await import("../src/services/task-result");
  // Simulate a torn import at the disposable storage boundary. The SDK
  // never emits duplicate keys, even when JSON.parse accepts the string.
  await db.query(`
    CREATE FUNCTION damage_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.progress = '{"page":1,"page":2}';
        RETURN NEW;
      END $$;
    CREATE TRIGGER damage BEFORE INSERT ON "TaskCheckpoints"
      FOR EACH ROW EXECUTE FUNCTION damage_checkpoint()`);
  try {
    await task.report('wait:60:{"page":1}');
  } finally {
    await db.query(
      'DROP TRIGGER damage ON "TaskCheckpoints"; DROP FUNCTION damage_checkpoint()',
    );
  }
  await Effect.runPromise(reconcileExecutions());
  assert.equal((await task.status()).status, "waiting");
  await assert.rejects(
    Effect.runPromise(
      readTaskResult(task.job.ownerId, task.command.requestId, 1),
    ),
    { _tag: "ProjectUnavailable" },
  );
});

test("a signed stop releases a durable wait once and the pinned guest resumes after loss of the outbox", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  // Advance only the first execution's log clock. Its checkpoint and input
  // must survive both the sweep and an independent compatibility hold.
  await db.query(`
    CREATE FUNCTION "ageAttempt"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW."runId" = '${run.id}' AND NEW.number = 1 THEN
        IF TG_OP = 'INSERT' THEN
          NEW."startedAt" := now() - interval '8 days';
        ELSE
          NEW."finishedAt" := now() - interval '7 days';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "ageAttempt" BEFORE INSERT OR UPDATE ON "TaskAttempts"
      FOR EACH ROW EXECUTE FUNCTION "ageAttempt"()
  `);
  t.after(async () => {
    await db.query(
      'DROP TRIGGER "ageAttempt" ON "TaskAttempts"; DROP FUNCTION "ageAttempt"()',
    );
  });
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const status = async () => {
    const [current] = await database.transaction((tx) =>
      recentTaskRuns(tx, { ownerId, ...input }),
    );
    assert.ok(current);
    return current;
  };
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const dispatch = (id: string) => Effect.runPromise(dispatchTask(id));
  const reconcile = () => Effect.runPromise(reconcileExecutions());
  function guest() {
    assert.equal(node.vms.size, 1);
    const [vm] = node.vms.values();
    assert.ok(vm);
    const { bootId, credentialId, ...command } = vm;
    return { command, bootId, credentialId };
  }
  const before = await status();
  await publish();
  const original = (await redis.queue.getJob(run.id))!.data;
  await dispatch(original);
  const first = guest();
  const ticket = node.tickets[0]!;
  const report = (body: string, scope = first) =>
    Effect.runPromise(submitTaskResult(scope, ticket.token + "\n" + body));
  const wait = 'log:128:0:wait:5:{"page":2}';
  const { inspectTaskRun } = await import("../src/services/task-result");
  const log = async () =>
    (await Effect.runPromise(inspectTaskRun(ownerId, run.id))).log.map(
      (entry) => entry.message,
    );
  assert.ok((await log()).includes("Attempt 1 started"));
  await assert.rejects(report(wait, { ...first, bootId: crypto.randomUUID() }));
  await assert.rejects(
    report(wait, {
      ...first,
      command: { ...first.command, ownerId: crypto.randomUUID() },
    }),
  );
  for (const invalid of [
    "wait:0:null",
    "wait:1:",
    "wait:1:NaN",
    "wait:1:1e999",
    "wait:2.5:0",
    "wait:1:" + JSON.stringify("é".repeat(32000)),
    "wait:604800:null",
  ]) {
    await assert.rejects(report(invalid));
  }
  const signals = await Promise.allSettled([report(wait), report(wait)]);
  assert.equal(
    signals.filter((signal) => signal.status === "fulfilled").length,
    1,
  );
  assert.equal(ticket.maxCheckpointBytes, 64000);
  const readCheckpoint = (owner = ownerId, number = 1) =>
    Effect.runPromise(readTaskResult(owner, run.id, number));
  await assert.rejects(readCheckpoint());
  node.loseStop = true;
  await reconcile();
  await publish();
  await dispatch(original);
  assert.equal((await status()).state, "running");
  assert.equal(node.tickets.length, 1);
  node.loseStop = false;
  await reconcile();
  const waiting = await status();
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.attempts[0]?.decision, "resume");
  const resumeAt = waiting.attempts[0]?.resumeAt;
  assert.ok(resumeAt);
  assert.equal(node.vms.size, 0);

  // Check early delivery before the separate log and checkpoint reads.
  // The wait starts when the guest saves progress, before stop confirmation.
  await redis.queue.obliterate({ force: true });
  await db.query('DELETE FROM "TaskRunOutbox" WHERE "runId"=$1', [run.id]);
  await publish();
  assert.ok(!(await redis.queue.getJob(run.id)));

  assert.ok(
    !(await log()).some(
      (message) =>
        message.startsWith("Attempt 1") || message.includes("128 bytes"),
    ),
  );
  assert.equal(await readCheckpoint(), '{"page":2}');
  await assert.rejects(readCheckpoint("foreign-owner"));
  await assert.rejects(readCheckpoint(ownerId, 2));
  await assert.rejects(
    db.query('DELETE FROM "TaskCheckpoints" WHERE "runId"=$1', [run.id]),
    /retention/,
  );
  await assert.rejects(
    db.query(
      'UPDATE "TaskCheckpoints" SET progress=\'false\' WHERE "runId"=$1',
      [run.id],
    ),
    /immutable/,
  );
  await delay(Math.max(0, Date.parse(resumeAt) - Date.now()) + 25);
  await publish();
  const next = (await redis.queue.getJob(run.id))!.data;
  assert.notEqual(next, original);
  await changeCompatibility(ownerId, input, releaseId, "flag");
  await dispatch(next);
  assert.equal((await status()).retryHold, "compatibility");
  await changeCompatibility(ownerId, input, releaseId, "resume");
  const grant = await db.query(
    'SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1',
    [ownerId],
  );
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [ownerId],
  );
  await dispatch(next);
  assert.equal((await status()).retryHold, "allowance");
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=$2 WHERE "ownerId"=$1',
    [ownerId, grant.rows[0].usedMilliCuMs],
  );
  await db.query(
    'INSERT INTO "NodeOccupancy" ("nodeId","cpuMillicores") VALUES ($1,$2)',
    [first.command.nodeId, node.evidence.cpuMillicores],
  );
  await dispatch(next);
  assert.deepEqual((await status()).attempts, waiting.attempts);
  await db.query('DELETE FROM "NodeOccupancy" WHERE "nodeId"=$1', [
    first.command.nodeId,
  ]);
  const proof = node.lastStop;
  assert.ok(proof);
  const replaceReceipt = (receipt: typeof proof) =>
    db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{cleanupReceipt}',$2::jsonb) WHERE "requestId"=$1`,
      [run.id, receipt],
    );
  await replaceReceipt({ ...proof, report: proof.report + " " });
  await dispatch(next);
  assert.equal(node.vms.size, 0);
  await replaceReceipt(proof);
  await Promise.all([dispatch(next), dispatch(next), dispatch(original)]);
  const second = guest();
  assert.equal(node.tickets.length, 2);
  assert.equal(second.command.release?.id, releaseId);
  assert.equal(second.command.cpuMillicores, 500);
  assert.ok(second.command.generation > first.command.generation);
  assert.deepEqual(node.tickets[1]!.payload, { name: "Asha" });
  assert.deepEqual(node.tickets[1]!.checkpoint, { page: 2 });
  await assert.rejects(report(wait));
  await assert.rejects(report(wait, second));
  // The original input and checkpoint use 25 of the remaining 32 bytes.
  await leaveTaskStorage(ownerId, 32);
  await assert.rejects(
    Effect.runPromise(
      submitTaskResult(second, node.tickets[1]!.token + "\n" + wait),
    ),
  );
  await assert.rejects(
    Effect.runPromise(
      submitTaskResult(second, node.tickets[1]!.token + '\n"ééé"'),
    ),
  );
  await Effect.runPromise(
    submitTaskResult(second, node.tickets[1]!.token + "\n42"),
  );
  await reconcile();
  const done = await status();
  assert.deepEqual(done.deadline, before.deadline);
  assert.equal(done.status, "succeeded");
  assert.equal(await Effect.runPromise(readTaskResult(ownerId, run.id)), "42");
  assert.equal(await readCheckpoint(), '{"page":2}');
});

// Redis is private to each test, but the PostgreSQL outbox spans the suite.
// One full Free queue can take the entire next batch when delivery is due again.
async function queueFiller(t: TestContext, ownerId: string) {
  const { input } = await published(ownerId);
  const runIds: string[] = [];
  t.after(async () => {
    const { cancelTask } = await import("../src/services/task-cancellation");
    for (const runId of runIds) {
      await Effect.runPromise(cancelTask(ownerId, { runId }));
    }
  });

  return async (key: number) => {
    const run = await Effect.runPromise(
      submitTask(ownerId, { ...input, idempotencyKey: String(key) }),
    );
    runIds.push(run.id);
    return run;
  };
}

test("a durable wait reserves a queue slot before cleanup and preserves the retry budget", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(
    undefined,
    256000,
    undefined,
    900,
    {
      safe: true,
      maxAdditionalAttempts: 1,
    },
  );
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const deliver = async () => {
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const job = await redis.queue.getJob(run.id);
    assert.ok(job);
    await Effect.runPromise(dispatchTask(job.data));
    const [vm] = node.vms.values();
    assert.ok(vm);
    const { bootId, credentialId, ...command } = vm;
    const ticket = node.tickets.at(-1)!;
    return (output: string) =>
      Effect.runPromise(
        submitTaskResult(
          { command, bootId, credentialId },
          ticket.token + "\n" + output,
        ),
      );
  };
  const reconcile = () => Effect.runPromise(reconcileExecutions());
  const first = await deliver();
  await first("wait:1:null");
  await reconcile();
  await delay(1050);
  const second = await deliver();
  assert.equal(node.tickets.at(-1)!.checkpoint, null);
  const submit = await queueFiller(t, ownerId);
  for (let n = 1; n < 100; n++) {
    await submit(n);
  }
  await assert.rejects(submit(100), { reason: "count" });
  await second("");
  await reconcile();
  await delay(5050);
  const retry = await deliver();
  assert.equal(node.tickets.at(-1)!.checkpoint, null);
  await retry('wait:1:{"page":3}');
  await assert.rejects(submit(100), { reason: "count" });
  await reconcile();
  await delay(1050);
  const resumed = await deliver();
  assert.deepEqual(node.tickets.at(-1)!.checkpoint, { page: 3 });
  await submit(100);
  await assert.rejects(resumed('wait:1:"no slot"'));
  await resumed("42");
  await reconcile();
  assert.equal(await Effect.runPromise(readTaskResult(ownerId, run.id)), "42");
});

test("Free permits 100 voluntary waits and a final execution with retries off", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  // Bring only this fixture's wake time forward. Keep the real claims,
  // signed stops and catalog limits for every guest.
  await db.query(`
    CREATE FUNCTION "wakeFixture"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW."resumeAt" := clock_timestamp();
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "wakeFixture" BEFORE INSERT ON "TaskCheckpoints"
      FOR EACH ROW EXECUTE FUNCTION "wakeFixture"();
  `);
  t.after(async () => {
    await db.query(
      'DROP TRIGGER "wakeFixture" ON "TaskCheckpoints"; DROP FUNCTION "wakeFixture"()',
    );
  });
  for (let page = 0; page <= 100; page++) {
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const job = await redis.queue.getJob(run.id);
    assert.ok(job);
    await Effect.runPromise(dispatchTask(job.data));
    const [vm] = node.vms.values();
    assert.ok(vm);
    const { bootId, credentialId, ...command } = vm;
    const ticket = node.tickets.at(-1)!;
    assert.equal(ticket.checkpoint, page || undefined);
    const report = (body: string) =>
      Effect.runPromise(
        submitTaskResult(
          { command, bootId, credentialId },
          ticket.token + "\n" + body,
        ),
      );
    if (page === 100) {
      await assert.rejects(report("wait:1:101"));
      await report("100");
    } else {
      await report("wait:1:" + (page + 1));
    }
    await Effect.runPromise(reconcileExecutions());
  }
  assert.equal(await Effect.runPromise(readTaskResult(ownerId, run.id)), "100");
  assert.equal(node.tickets.length, 101);

  const { inspectTaskRun, earlierTaskAttempts } =
    await import("../src/services/task-result");
  const detail = await Effect.runPromise(inspectTaskRun(ownerId, run.id));
  assert.equal(detail.attempts[0]?.number, 90);
  assert.equal(detail.attempts.at(-1)?.number, 101);
  assert.ok(detail.log.length <= 32);
  assert.match(detail.log.at(-1)!.message, /Run ended/);
  assert.ok(!JSON.stringify(detail).includes("Asha"));
  const earlier = (owner: string, before: number) =>
    Effect.runPromise(earlierTaskAttempts(owner, { runId: run.id, before }));
  await assert.rejects(earlier("another-owner", 90), {
    _tag: "ProjectUnavailable",
  });
  // A valid cursor on a different owner's empty run must not return
  // attempt metadata from this run, even when numbers would match.
  const other = await published();
  const queued = await Effect.runPromise(
    submitTask(other.ownerId, other.input),
  );
  const empty = await Effect.runPromise(
    earlierTaskAttempts(other.ownerId, { runId: queued.id, before: 4 }),
  );
  assert.deepEqual(empty, []);
  const { cancelTask } = await import("../src/services/task-cancellation");
  await Effect.runPromise(cancelTask(other.ownerId, { runId: queued.id }));
  const page = await earlier(ownerId, 90);
  assert.equal(page.length, 12);
  assert.equal(page[0]?.number, 78);
  assert.equal(page.at(-1)?.number, 89);
  assert.equal(page.at(-1)?.decision, "resume");
  assert.ok(!JSON.stringify(page).includes("progress"));
  assert.equal(
    await Effect.runPromise(readTaskResult(ownerId, run.id, 89)),
    "89",
  );
  const oldest = await earlier(ownerId, 4);
  assert.deepEqual(
    oldest.map((attempt) => attempt.number),
    [1, 2, 3],
  );
});

test("a held wait expires on its original deadline and only terminal retention collects progress", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published();
  // Age the disposable run at acceptance and at expiry. Keep the ordinary
  // immutability, execution, hold and retention checks enabled.
  await db.query(`
    CREATE FUNCTION "ageFixtureRun"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='INSERT' THEN
        NEW."acceptedAt" := now() - interval '9 days';
        NEW.deadline := now() + interval '5 seconds';
      ELSIF OLD.state <> 'terminal' AND NEW.state='terminal' THEN
        NEW."terminalAt" := now() - interval '8 days';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "ageFixtureRun" BEFORE INSERT OR UPDATE ON "TaskRuns"
      FOR EACH ROW EXECUTE FUNCTION "ageFixtureRun"();
  `);
  t.after(async () => {
    await db.query(
      'DROP TRIGGER "ageFixtureRun" ON "TaskRuns"; DROP FUNCTION "ageFixtureRun"()',
    );
  });
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  const replay = () => Effect.runPromise(submitTask(ownerId, input));
  const read = () => Effect.runPromise(readTaskResult(ownerId, run.id, 1));
  await publish();
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(run.id))!.data),
  );
  const [vm] = node.vms.values();
  assert.ok(vm);
  const { bootId, credentialId, ...command } = vm;
  await changeCompatibility(ownerId, input, releaseId, "flag");
  await Effect.runPromise(
    submitTaskResult(
      { command, bootId, credentialId },
      node.tickets[0]!.token + "\nwait:1:42",
    ),
  );
  await Effect.runPromise(reconcileExecutions());
  await delay(1050);
  await publish();
  const due = (await redis.queue.getJob(run.id))!.data;
  await Effect.runPromise(dispatchTask(due));
  assert.equal(await read(), "42");
  assert.equal((await replay()).state, "queued");
  await delay(4050);
  await changeCompatibility(ownerId, input, releaseId, "resume");
  await Effect.runPromise(dispatchTask(due));
  await publish();
  await assert.rejects(read());
  await publish();
  assert.deepEqual(await replay(), {
    ...run,
    state: "terminal",
    expired: true,
  });
  assert.equal(node.tickets.length, 1);
  const retained = await db.query(
    'SELECT 1 FROM "TaskCheckpoints" WHERE "runId"=$1',
    [run.id],
  );
  assert.equal(retained.rowCount, 0);
});

test("a retryable running task reserves its queue space until its last attempt", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(
    undefined,
    256000,
    undefined,
    900,
    {
      safe: true,
      maxAdditionalAttempts: 1,
    },
  );
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  let previous: string | undefined;
  const deliver = async () => {
    // Earlier runs and the 99 fillers can occupy the whole first batch.
    // Exercise the worker's next sweep before delivering a refreshed job.
    await untilReady(async () => {
      await publish();
      const job = await redis.queue.getJob(run.id);
      if (!job || job.data === previous) return false;
      previous = job.data;
      await Effect.runPromise(dispatchTask(job.data));
      return true;
    });
  };
  node.loseAssignment = true;
  await deliver();
  const submit = await queueFiller(t, ownerId);
  for (let n = 1; n < 100; n++) {
    await submit(n);
  }
  await assert.rejects(submit(100), { reason: "count" });
  await Effect.runPromise(reconcileExecutions());
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).state,
    "queued",
  );
  await assert.rejects(submit(100), { reason: "count" });
  node.loseAssignment = false;
  await deliver();
  assert.equal(node.tickets.length, 2);
  assert.equal((await submit(100)).state, "queued");
});

test("the same absolute deadline stops active work and fences delayed capacity, quota and compatibility releases", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  // PostgreSQL can report the next millisecond before the guest clock.
  node.startedAt = (scope) => scope.issuedAt - 1;
  const { ownerId, input, releaseId } = await published();
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { cancelTask } = await import("../src/services/task-cancellation");
  // Shorten only the initial acceptance in this isolated schema.
  await db.query(`
    CREATE FUNCTION "shortDeadline"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      NEW.deadline := clock_timestamp() + interval '3 seconds';
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "shortDeadline" BEFORE INSERT ON "TaskRuns"
      FOR EACH ROW EXECUTE FUNCTION "shortDeadline"();
  `);
  t.after(async () => {
    await db.query(
      'DROP TRIGGER "shortDeadline" ON "TaskRuns"; DROP FUNCTION "shortDeadline"()',
    );
  });
  const submit = (key: string) =>
    Effect.runPromise(submitTask(ownerId, { ...input, idempotencyKey: key }));
  const active = await submit("active");
  const waiting = await submit("waiting");
  const history = () =>
    database.transaction((tx) => recentTaskRuns(tx, { ownerId, ...input }));
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  await publish();
  const deliver = async (id: string) => {
    const job = await redis.queue.getJob(id);
    assert.ok(job);
    await Effect.runPromise(dispatchTask(job.data));
  };
  await deliver(active.id);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const { bootId, credentialId, ...command } = guest;
  await deliver(waiting.id);
  assert.equal(node.tickets.length, 1);
  const queued = (await history())[0]!;
  assert.equal(queued.status, "queued");
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
    [ownerId],
  );
  await deliver(waiting.id);
  await changeCompatibility(ownerId, input, releaseId, "flag");
  await delay(Math.max(0, queued.deadline.getTime() - Date.now()) + 20);
  // No outbox worker is polling. A stale view must not advertise
  // another start or offer cancellation once the deadline has passed.
  const [overdue] = await history();
  assert.equal(overdue?.status, "expired");
  assert.equal(overdue?.canCancel, false);
  await assert.rejects(
    Effect.runPromise(
      submitTaskResult(
        { command, bootId, credentialId },
        node.tickets[0]!.token + "\n42",
      ),
    ),
  );
  await Effect.runPromise(cancelTask(ownerId, { runId: active.id }));
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  const duration = node.durations.get(command.executionId)!;
  const maximum =
    Math.min(command.expiresAt, command.leaseExpiresAt) - command.issuedAt;
  assert.ok(
    duration <= maximum,
    `guest ran ${duration} ms for a ${maximum} ms grant`,
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="includedMilliCuMs"+3600000000 WHERE "ownerId"=$1`,
    [ownerId],
  );
  await changeCompatibility(ownerId, input, releaseId, "resume");
  // The old notification is still valid in Redis. Try it before the sweep.
  await deliver(waiting.id);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [ownerId],
  );
  await deliver(waiting.id);
  await publish();
  assert.equal(node.tickets.length, 1);
  const [held, expired] = await history();
  assert.equal(held?.status, "expired");
  assert.deepEqual(held?.attempts, []);
  assert.deepEqual(held?.deadline, queued.deadline);
  assert.equal(expired?.status, "expired");
  assert.equal(expired?.attempts[0]?.decision, "deadline");
  assert.equal((await submit("waiting")).state, "terminal");
});

test("the absolute deadline expires queued work even with no outbox and no capacity", async () => {
  await using redis = await taskRedis();
  const { ownerId, input } = await published();
  const original = await Effect.runPromise(submitTask(ownerId, input));
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO "TaskReleasePins" ("ownerId","runId","releaseId","taskId","origin",hardware)
    SELECT "ownerId",$1,"releaseId","taskId","origin",hardware FROM "TaskReleasePins" WHERE "runId"=$2`,
    [id, original.id],
  );
  await db.query(
    `INSERT INTO "TaskRuns" ("ownerId","runId","projectId","environmentId","serviceId","keyHash",fingerprint,"rootRunId",depth,
    payload,"payloadBytes","retentionDays","acceptedAt",deadline)
    SELECT "ownerId",$1,"projectId","environmentId","serviceId",repeat('a',64),fingerprint,$1,0,payload,"payloadBytes",7,
    now()-interval '8 days',now()-interval '1 day' FROM "TaskRuns" WHERE "runId"=$2`,
    [id, original.id],
  );
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const expired = await db.query(
    `SELECT state,(SELECT count(*)::int FROM "TaskRunOutbox" WHERE "runId"=$1) intents
    FROM "TaskRuns" WHERE "runId"=$1`,
    [id],
  );
  assert.deepEqual(expired.rows, [{ state: "terminal", intents: 0 }]);
});

test("a hold, exhausted allowance and busy Free slot keep accepted runs queued without an attempt", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, releaseId } = await published();
  const first = await Effect.runPromise(submitTask(ownerId, input));
  const other = await published(ownerId);
  const second = await Effect.runPromise(submitTask(ownerId, other.input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const dispatch = async (id: string) => {
    await db.query(
      'UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1',
      [id],
    );
    await Effect.runPromise(publishTaskNotifications(redis.queue));
    const { rows } = await db.query(
      'SELECT "notificationId" FROM "TaskRunOutbox" WHERE "runId"=$1',
      [id],
    );
    await Effect.runPromise(dispatchTask(rows[0].notificationId));
  };
  await changeCompatibility(ownerId, input, releaseId, "flag");
  await dispatch(first.id);
  await changeCompatibility(ownerId, input, releaseId, "resume");
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution-'cleanupReceipt' WHERE "requestId"=$1`,
    [releaseId],
  );
  await dispatch(first.id);
  assert.equal(node.vms.size, 0);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution||'{"cleanupReceipt":"fixture"}'::jsonb WHERE "requestId"=$1`,
    [releaseId],
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
    [ownerId],
  );
  await dispatch(first.id);
  assert.equal(node.vms.size, 0);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [ownerId],
  );
  node.loseAssignment = true;
  await dispatch(first.id);
  assert.equal(node.tickets.length, 1);
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const [unknown] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.equal(unknown?.status, "recovery");
  assert.equal(unknown.accessRevoked, true);
  await dispatch(second.id);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, other.input))).state,
    "queued",
  );
  node.loseStop = true;
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  await dispatch(second.id);
  assert.equal(node.tickets.length, 1);
  const attempts = await db.query(
    `SELECT state FROM "ResourceStarts" WHERE "ownerId"=$1 AND workload='task-attempt'`,
    [ownerId],
  );
  assert.deepEqual(attempts.rows, [{ state: "recovery" }]);
  node.loseStop = false;
  node.loseAssignment = false;
  await Effect.runPromise(reconcileExecutions());
  const [run] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.equal(run?.status, "interrupted");
  await dispatch(second.id);
  assert.equal(node.tickets.length, 2);
  const [active] = node.vms.values();
  assert.equal(active?.requestId, second.id);
});

test("a delayed hook delivery cannot use expired input before physical collection", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(
    undefined,
    256000,
    undefined,
    900,
    0,
    { onCancel: {} },
  );
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  const { id } = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask } = await import("../src/services/bounded-executions");
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const notification = crypto.randomUUID();
  // A restored acceptance can have a later absolute deadline than the
  // terminal data limit. Leave the payload in place until the sweep.
  const runId = crypto.randomUUID();
  await db.query(
    `INSERT INTO "TaskReleasePins" ("ownerId","runId","releaseId","taskId",origin,hardware,"hookHardware")
    SELECT "ownerId",$1,"releaseId","taskId",origin,hardware,"hookHardware" FROM "TaskReleasePins" WHERE "runId"=$2`,
    [runId, id],
  );
  await db.query(
    `INSERT INTO "TaskRuns" ("ownerId","runId","projectId","environmentId","serviceId","keyHash",fingerprint,"rootRunId",depth,
    payload,"payloadBytes","retentionDays","acceptedAt",deadline,"terminalAt","cancelRequestedAt",state,hooks,"hookState")
    SELECT "ownerId",$1,"projectId","environmentId","serviceId",repeat('a',64),fingerprint,$1,0,payload,"payloadBytes",14,
    now()-interval '16 days',now()+interval '1 day',now()-interval '15 days',now()-interval '15 days','terminal',hooks,'queued'
    FROM "TaskRuns" WHERE "runId"=$2`,
    [runId, id],
  );
  await db.query(
    `INSERT INTO "TaskRunOutbox" ("ownerId","runId","notificationId","dueAt")
    VALUES ($1,$2,$3,now()+interval '30 seconds')`,
    [ownerId, runId, notification],
  );
  await Effect.runPromise(dispatchTask(notification));
  assert.equal(node.tickets.length, 0);
  assert.equal(node.vms.size, 0);
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const runs = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  const expired = runs.find((item) => item.id === runId);
  assert.equal(expired?.expired, true);
  assert.equal(expired.hookState, "expired");
  assert.equal(expired.status, "cancelled");
});

test("expired terminal data is collected without losing the accepted key or code pin", async () => {
  await using redis = await taskRedis();
  const { ownerId, input } = await published();
  // Backdate a single disposable acceptance. Retention guards stay enabled.
  await db.query(
    `ALTER TABLE "TaskRuns" ALTER COLUMN "acceptedAt" SET DEFAULT now()-interval '45 days'`,
  );
  const run = await Effect.runPromise(submitTask(ownerId, input)).finally(() =>
    db.query(
      `ALTER TABLE "TaskRuns" ALTER COLUMN "acceptedAt" SET DEFAULT statement_timestamp()`,
    ),
  );
  await db.query(
    `INSERT INTO "TaskResults" ("ownerId","runId","executionId",generation,result) VALUES ($1,$2,gen_random_uuid(),1,'42')`,
    [ownerId, run.id],
  );
  await db.query(
    `UPDATE "TaskRuns" SET state='terminal',"terminalAt"=now()-interval '8 days' WHERE "runId"=$1`,
    [run.id],
  );
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const remaining = await db.query(
    `SELECT payload,result FROM "TaskRuns" LEFT JOIN "TaskResults" USING ("ownerId","runId") WHERE "runId"=$1`,
    [run.id],
  );
  assert.deepEqual(remaining.rows, [{ payload: null, result: null }]);
  await assert.rejects(
    db.query(
      `INSERT INTO "TaskResults" ("ownerId","runId","executionId",generation,result)
       VALUES ($1,$2,gen_random_uuid(),1,'99')`,
      [ownerId, run.id],
    ),
    /terminal/,
  );
  assert.deepEqual(await Effect.runPromise(submitTask(ownerId, input)), {
    ...run,
    state: "terminal",
    expired: true,
  });
});

test("a changed source binding revokes active authority before the next task exchange", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { rows } = await db.query(
    'SELECT "notificationId" FROM "TaskRunOutbox" WHERE "runId"=$1',
    [run.id],
  );
  await Effect.runPromise(dispatchTask(rows[0].notificationId));
  assert.equal(node.tickets.length, 1);
  await db.query(
    `UPDATE "ProjectServices" SET source=source||'{"branch":"other"}'::jsonb WHERE id=$1`,
    [input.serviceId],
  );
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb((execution->>'heartbeatAt')::bigint - 10500))
    WHERE "requestId"=$1`,
    [run.id],
  );
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 1);
  const stopped = await db.query(
    `SELECT r.state,t.result FROM "TaskRuns" r LEFT JOIN "TaskResults" t USING ("ownerId","runId") WHERE r."runId"=$1`,
    [run.id],
  );
  assert.deepEqual(stopped.rows, [{ state: "terminal", result: null }]);
});

test("an attempt that cannot store its result explains the interruption without replaying", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published(undefined, 256000, undefined, 9);
  const run = await Effect.runPromise(submitTask(ownerId, input));
  await leaveTaskStorage(ownerId, 15);
  node.output = "42";
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { inspectTaskRun } = await import("../src/services/task-result");
  const notification = (await redis.queue.getJob(run.id))!.data;
  await Effect.runPromise(dispatchTask(notification));
  await delay(2200);
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  const detail = await Effect.runPromise(inspectTaskRun(ownerId, run.id));
  assert.ok(
    detail.log.some(
      (entry) => entry.message === "Task data not saved · Storage full",
    ),
  );
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).id,
    run.id,
  );
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 1);
});

test("a short attempt collects a handler failure before the regular heartbeat", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  node.output = "";
  const { ownerId, input } = await published(undefined, 256000, undefined, 9);
  const run = await Effect.runPromise(submitTask(ownerId, input));
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { rows } = await db.query(
    'SELECT "notificationId" FROM "TaskRunOutbox" WHERE "runId"=$1',
    [run.id],
  );
  await Effect.runPromise(dispatchTask(rows[0].notificationId));
  assert.equal(node.tickets.length, 1);
  await delay(2200);
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  const { database } = await import("@repo/database");
  const { recentTaskRuns } = await import("../src/services/job-releases");
  const [outcome] = await database.transaction((tx) =>
    recentTaskRuns(tx, { ownerId, ...input }),
  );
  assert.equal(outcome?.status, "failed");
  assert.equal(node.vms.size, 0);
  assert.equal(node.tickets.length, 1);
});
