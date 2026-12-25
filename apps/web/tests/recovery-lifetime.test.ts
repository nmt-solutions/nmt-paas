import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import "./task-submission-fixture";
import { taskRedis } from "../test/task-redis";

test("console recovery releases the task queue on shutdown and resumes after re-registration", async () => {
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
    } finally {
      await stopRecovery();
    }
    assert.equal(await redis.queue.getWorkersCount(), 0);
  }
});
