import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import "./task-submission-fixture";
import { taskRedis } from "../test/task-redis";

async function exerciseRecovery(stallRedis: boolean) {
  await using redis = await taskRedis();
  Object.assign(process.env, {
    NEXT_RUNTIME: "nodejs",
    REDIS_HOST: redis.connection.host,
    REDIS_PORT: String(redis.connection.port),
    REDIS_PASSWORD: redis.connection.password,
    WORKOS_CLIENT_ID: "fixture",
    WORKOS_API_KEY: randomUUID(),
    WORKOS_COOKIE_PASSWORD: randomUUID(),
    NEXT_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost/api/auth/callback",
    GITHUB_APP_ID: "1",
    GITHUB_APP_SLUG: "fixture",
    GITHUB_APP_PRIVATE_KEY: randomUUID(),
    ENV_ENCRYPTION_KEY: randomUUID(),
  });
  const { register, stopRecovery } = await import("../src/instrumentation");
  const client = await redis.queue.client;
  assert.ok("call" in client && typeof client.call === "function");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await Promise.all([register(), register()]);
      for (
        let poll = 0;
        poll < 100 && !(await redis.queue.getWorkersCount());
        poll++
      ) {
        await delay(50);
      }
      assert.equal(await redis.queue.getWorkersCount(), 1);
      if (stallRedis && attempt === 0) {
        // Pause only this test's disposable server. Shutdown must release the
        // consumer before Redis resumes processing commands on its own.
        await client.call("CLIENT", "PAUSE", 8_000, "ALL");
        try {
          const start = performance.now();
          await stopRecovery();
          assert.ok(
            performance.now() - start < 5_000,
            "Shutdown waited for Redis",
          );
        } finally {
          await client.call("CLIENT", "UNPAUSE");
        }
      }
    } finally {
      await stopRecovery();
    }
    assert.equal(await redis.queue.getWorkersCount(), 0);
  }
}

test("console recovery releases the task queue on shutdown and resumes after re-registration", () =>
  exerciseRecovery(false));

test("console recovery shuts down during a Redis stall and restarts with one consumer", () =>
  exerciseRecovery(true));
