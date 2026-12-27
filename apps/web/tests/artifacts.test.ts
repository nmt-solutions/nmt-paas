import assert from "node:assert/strict";
import { test, after } from "node:test";
import * as Effect from "effect/Effect";
import review from "../src/config/artifacts.json";
import { db, published, leaveTaskStorage } from "./task-submission-fixture";
import { machine } from "./task-machine.fixture";
import { taskRedis } from "../test/task-redis";
import { artifactBucket } from "../test/console/artifact-store";

const bucket = await artifactBucket();
after(() => bucket[Symbol.asyncDispose]());
const {
  endpoint,
  bucket: name,
  accessKeyId,
  secretAccessKey,
} = bucket.settings;
Object.assign(review, { enabled: true, passed: ["P10"], bucket: name });
Object.assign(process.env, {
  ARTIFACT_ENDPOINT: endpoint,
  ARTIFACT_ACCESS_KEY: accessKeyId,
  ARTIFACT_SECRET: secretAccessKey,
});
const { submitTask } = await import("../src/services/task-submission");
const { publishTaskNotifications } =
  await import("../src/services/task-dispatch");

test("only the live guest publishes a verified result, available after confirmed cleanup", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input, target } = await published();
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const read = () => Effect.runPromise(readTaskResult(ownerId, run.id));
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(run.id))!.data),
  );
  const [guest] = node.vms.values();
  assert.ok(guest);
  const { bootId, credentialId, ...command } = guest;
  const submit = (generation: number) =>
    Effect.runPromise(
      submitTaskResult(
        {
          bootId,
          credentialId,
          command: { ...command, generation },
        },
        node.tickets[0]!.token + '\n{"total":17}',
      ),
    );
  await assert.rejects(submit(command.generation + 1));
  assert.equal(bucket.objects.size, 0);
  await submit(command.generation);
  assert.equal(bucket.objects.size, 1);
  await assert.rejects(read());
  await assert.rejects(submit(command.generation));
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  assert.equal(await read(), '{"total":17}');
  // Previously served public responses leave room for just one more result.
  await db.query(
    `INSERT INTO "PublicTransfers" ("ownerId","serviceId","environmentId","monthStart",bytes,"releasedAt")
    VALUES ($1,$2,$3,date_trunc('month',now() at time zone 'UTC')::date,4999999976,now())
    ON CONFLICT ("ownerId","monthStart","serviceId","environmentId")
    DO UPDATE SET bytes="PublicTransfers".bytes+4999999976`,
    [ownerId, target.serviceId, target.environmentId],
  );
  assert.equal(await read(), '{"total":17}');
  await assert.rejects(read(), { _tag: "TransferLimit" });
  await db.query(
    `UPDATE "UserAccounts" SET plan='Starter' WHERE "ownerId"=$1`,
    [ownerId],
  );
  assert.equal(await read(), '{"total":17}');
  await assert.rejects(
    Effect.runPromise(readTaskResult("another-owner", run.id)),
  );
  for (const value of bucket.objects.values()) value.fill(0);
  await assert.rejects(read());
});

test("the last two bytes go to the private result before optional log storage", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  await leaveTaskStorage(ownerId, 17);
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { inspectTaskRun, readTaskResult } =
    await import("../src/services/task-result");
  await Effect.runPromise(publishTaskNotifications(redis.queue));
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(run.id))!.data),
  );
  const [guest] = node.vms.values();
  assert.ok(guest);
  const { bootId, credentialId, ...command } = guest;
  await Effect.runPromise(
    submitTaskResult(
      { bootId, credentialId, command },
      node.tickets[0]!.token + "\nlog:100000:1:42",
    ),
  );
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  assert.equal(await Effect.runPromise(readTaskResult(ownerId, run.id)), "42");
  const saved = await Effect.runPromise(inspectTaskRun(ownerId, run.id));
  assert.ok(
    saved.log.some((entry) => entry.message === "Log skipped · Storage full"),
  );
  await assert.rejects(
    Effect.runPromise(
      submitTask(ownerId, { ...input, idempotencyKey: "another", payload: 0 }),
    ),
    { reason: "objects" },
  );
});

test("expired result cleanup retries a failed delete without disturbing retained objects", async (t) => {
  await using redis = await taskRedis();
  const node = await machine(t);
  const { ownerId, input } = await published();
  const initial = bucket.objects.size;
  await db.query(`
    CREATE FUNCTION "ageArtifactRun"() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='INSERT' THEN
        NEW."acceptedAt" := now() - interval '9 days';
      ELSIF OLD.state <> 'terminal' AND NEW.state='terminal' THEN
        NEW."terminalAt" := now() - interval '8 days';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER "ageArtifactRun" BEFORE INSERT OR UPDATE ON "TaskRuns"
      FOR EACH ROW EXECUTE FUNCTION "ageArtifactRun"()
  `);
  t.after(async () => {
    await db.query(
      'DROP TRIGGER "ageArtifactRun" ON "TaskRuns"; DROP FUNCTION "ageArtifactRun"()',
    );
  });
  const run = await Effect.runPromise(submitTask(ownerId, input));
  const { dispatchTask, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { submitTaskResult } = await import("../src/services/task-broker");
  const { readTaskResult } = await import("../src/services/task-result");
  const { collectExpiredResults } =
    await import("../src/services/task-dispatch");
  const publish = () =>
    Effect.runPromise(publishTaskNotifications(redis.queue));
  await publish();
  await Effect.runPromise(
    dispatchTask((await redis.queue.getJob(run.id))!.data),
  );
  const [guest] = node.vms.values();
  assert.ok(guest);
  const { bootId, credentialId, ...command } = guest;
  await Effect.runPromise(
    submitTaskResult(
      { bootId, credentialId, command },
      node.tickets[0]!.token + "\n42",
    ),
  );
  await Effect.runPromise(reconcileExecutions());
  await Effect.runPromise(reconcileExecutions());
  await assert.rejects(Effect.runPromise(readTaskResult(ownerId, run.id)));
  await publish();
  bucket.failure.remove = true;
  await Effect.runPromise(collectExpiredResults());
  assert.equal(bucket.objects.size, initial + 1);
  // A failed remove is still charged. The original request can replay
  // while the same input under a new key would exceed the allowance.
  await leaveTaskStorage(ownerId, 15);
  const next = () =>
    Effect.runPromise(
      submitTask(ownerId, { ...input, idempotencyKey: "new-run" }),
    );
  await assert.rejects(next(), { reason: "objects" });
  const replay = await Effect.runPromise(submitTask(ownerId, input));
  assert.equal(replay.id, run.id);
  assert.equal(replay.expired, true);
  bucket.failure.remove = false;
  await Effect.runPromise(collectExpiredResults());
  assert.equal(bucket.objects.size, initial);
  // Even after object removal the immutable private receipt occupies the
  // unique result slot. A delayed insert cannot recreate an inline value.
  await assert.rejects(
    db.query(
      `INSERT INTO "TaskResults" ("ownerId","runId","executionId",generation,result)
     VALUES ($1,$2,gen_random_uuid(),1,'99')`,
      [ownerId, run.id],
    ),
  );
  await assert.rejects(Effect.runPromise(readTaskResult(ownerId, run.id)));
  assert.notEqual((await next()).id, run.id);
  assert.equal(
    (await Effect.runPromise(submitTask(ownerId, input))).id,
    run.id,
  );
});

test("two services share one allowance, immutable metadata and a single transfer claim", async () => {
  const { manageArtifacts, transferArtifact } =
    await import("../src/services/artifacts");
  const { ArtifactStore } = await import("../src/services/artifact-store");
  const { ownerId, target: first } = await published();
  const { target: second } = await published(ownerId);
  await leaveTaskStorage(ownerId, 3);
  const command = {
    action: "upload" as const,
    bytes: 3,
    requestId: crypto.randomUUID(),
    name: "a.txt",
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  const targets = [first, second].map(({ projectId, serviceId }) => ({
    ownerId,
    projectId,
    serviceId,
  }));
  const claims = await Promise.allSettled(
    targets.map((scope) => Effect.runPromise(manageArtifacts(scope, command))),
  );
  assert.equal(claims.filter((item) => item.status === "fulfilled").length, 1);
  const winner = claims.findIndex((item) => item.status === "fulfilled");
  const scope = targets[winner]!;
  const other = targets[1 - winner]!;
  await assert.rejects(
    Effect.runPromise(
      manageArtifacts(other, { ...command, requestId: crypto.randomUUID() }),
    ),
  );
  const grant = await Effect.runPromise(manageArtifacts(scope, command));
  assert.ok("token" in grant);
  await assert.rejects(
    Effect.runPromise(
      manageArtifacts(scope, { ...command, name: "changed.txt" }),
    ),
  );
  await assert.rejects(
    db.query(`UPDATE "Artifacts" SET bytes=2 WHERE id=$1`, [grant.id]),
    /immutable/,
  );
  const send = (target: typeof scope, token: string, body = "abc") =>
    Effect.runPromise(
      transferArtifact(
        target,
        new Request("http://127.0.0.1/", {
          method: "PUT",
          headers: { authorization: "Bearer " + token, "content-length": "3" },
          body,
        }),
      ).pipe(Effect.provide(ArtifactStore.layer)),
    );
  await assert.rejects(send(other, grant.token));
  await assert.rejects(send({ ...scope, ownerId: "foreign" }, grant.token));
  const attempts = await Promise.allSettled([
    send(scope, grant.token),
    send(scope, grant.token),
  ]);
  assert.equal(
    attempts.filter((item) => item.status === "fulfilled").length,
    1,
  );
  const listed = await Effect.runPromise(
    manageArtifacts(scope, { action: "list" }),
  );
  assert.ok("items" in listed && listed.items?.[0]?.state === "ready");
  await assert.rejects(
    Effect.runPromise(
      manageArtifacts(other, { action: "download", id: grant.id }),
    ),
  );
});

test("losing the project while streaming a body prevents even the storage write", async () => {
  const { manageArtifacts, transferArtifact } =
    await import("../src/services/artifacts");
  const { ArtifactStore } = await import("../src/services/artifact-store");
  const {
    ownerId,
    target: { projectId, serviceId },
  } = await published();
  const scope = { ownerId, projectId, serviceId };
  const grant = await Effect.runPromise(
    manageArtifacts(scope, {
      action: "upload",
      bytes: 3,
      requestId: crypto.randomUUID(),
      name: "old.txt",
      sha256:
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    }),
  );
  assert.ok("token" in grant);
  const before = bucket.objects.size;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        await db.query(
          `UPDATE "Projects" SET "userId"='different' WHERE id=$1`,
          [projectId],
        );
        controller.enqueue(Buffer.from("abc"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const options: RequestInit & { duplex: "half" } = {
    method: "PUT",
    duplex: "half",
    body,
    headers: { authorization: "Bearer " + grant.token, "content-length": "3" },
  };
  await assert.rejects(
    Effect.runPromise(
      transferArtifact(scope, new Request("http://127.0.0.1/", options)).pipe(
        Effect.provide(ArtifactStore.layer),
      ),
    ),
  );
  assert.equal(bucket.objects.size, before);
});

test("the owner can reach earlier files after a full page of upload sessions", async () => {
  const { manageArtifacts } = await import("../src/services/artifacts");
  const { ownerId, target } = await published();
  const scope = {
    ownerId,
    projectId: target.projectId,
    serviceId: target.serviceId,
  };
  await db.query(
    `INSERT INTO "Artifacts" ("ownerId","projectId","serviceId","environmentId","requestId",name,bytes,sha256,"createdAt","expiresAt",state)
    SELECT $1,$2,$3,$4,gen_random_uuid(),'file-'||number,1,repeat('f',64),now()-number*interval '1 second',now()+interval '15 minutes','reserved'
    FROM generate_series(1,101) number`,
    [ownerId, target.projectId, target.serviceId, target.environmentId],
  );
  const first = await Effect.runPromise(
    manageArtifacts(scope, { action: "list" }),
  );
  assert.ok("items" in first && first.items);
  const next = await Effect.runPromise(
    manageArtifacts(scope, { action: "list", before: first.items.at(-1)!.id }),
  );
  assert.ok("items" in next && next.items);
  assert.equal(next.items[0]?.name, "file-101");
});

test("collection cannot erase a result while the acceptance transaction commits", async () => {
  const { collectExpiredResults } =
    await import("../src/services/task-dispatch");
  const { privateArtifacts } = await import("../src/services/artifact-objects");
  const { ownerId, target } = await published();
  const manifest = {
    id: crypto.randomUUID(),
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  };
  const store = privateArtifacts(bucket.settings);
  await db.query(
    `INSERT INTO "Artifacts" (id,"ownerId","projectId","serviceId","environmentId","requestId","runId","executionId",generation,name,bytes,sha256,"expiresAt",state)
    VALUES ($1,$2,$3,$4,$5,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,'result.json',3,$6,now()-interval '1 second','uploading')`,
    [
      manifest.id,
      ownerId,
      target.projectId,
      target.serviceId,
      target.environmentId,
      manifest.sha256,
    ],
  );
  await store.publish(manifest, Buffer.from("abc"));
  await db.query("BEGIN");
  let cleanup;
  try {
    await db.query(`UPDATE "Artifacts" SET state='ready' WHERE id=$1`, [
      manifest.id,
    ]);
    cleanup = Effect.runPromise(collectExpiredResults());
    await Promise.race([
      cleanup,
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
  } finally {
    await db.query("COMMIT");
  }
  await cleanup;
  assert.equal((await store.read(manifest)).toString(), "abc");
});

test("a digest mismatch or expired upload cannot publish, and a read grant cannot bypass the monthly byte ceiling", async () => {
  const { manageArtifacts, transferArtifact } =
    await import("../src/services/artifacts");
  const { ArtifactStore } = await import("../src/services/artifact-store");
  const {
    ownerId,
    target: { projectId, serviceId },
  } = await published();
  const scope = { ownerId, projectId, serviceId };
  async function issue(id?: string) {
    const response = await Effect.runPromise(
      manageArtifacts(
        scope,
        id
          ? { action: "download", id }
          : {
              action: "upload",
              bytes: 3,
              name: "report",
              requestId: crypto.randomUUID(),
              sha256:
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            },
      ),
    );
    assert.ok("token" in response);
    return response;
  }
  const transfer = (token: string, body?: string) =>
    Effect.runPromise(
      transferArtifact(
        scope,
        new Request("http://127.0.0.1/", {
          method: body ? "PUT" : "GET",
          headers: {
            authorization: "Bearer " + token,
            ...(body && { "content-length": String(body.length) }),
          },
          body,
        }),
      ).pipe(Effect.provide(ArtifactStore.layer)),
    );
  const before = bucket.objects.size;
  const stale = await issue();
  await db.query(
    `UPDATE "ArtifactGrants" SET "expiresAt"=now()-interval '1 second' WHERE "artifactId"=$1`,
    [stale.id],
  );
  await assert.rejects(transfer(stale.token, "abc"), { status: 410 });
  const changed = await issue();
  await assert.rejects(transfer(changed.token, "abd"), { status: 422 });
  const oversized = await issue();
  await assert.rejects(transfer(oversized.token, "abcd"), { status: 413 });
  assert.equal(bucket.objects.size, before);
  const good = await issue();
  await transfer(good.token, "abc");

  // Removal after a verified read must still invalidate the one-shot grant.
  const revoked = await issue();
  await transfer(revoked.token, "abc");
  const read = await issue(revoked.id);
  const { privateArtifacts } = await import("../src/services/artifact-objects");
  const store = privateArtifacts(bucket.settings);
  const request = new Request("http://127.0.0.1/", {
    headers: { authorization: "Bearer " + read.token },
  });
  await assert.rejects(
    Effect.runPromise(
      transferArtifact(scope, request).pipe(
        Effect.provideService(ArtifactStore, {
          ...store,
          async read(file) {
            const data = await store.read(file);
            await store.remove(file);
            await db.query(
              `UPDATE "Artifacts" SET state='removed' WHERE id=$1`,
              [file.id],
            );
            return data;
          },
        }),
      ),
    ),
    { status: 410 },
  );
  await db.query(
    `INSERT INTO "ArtifactTransfers" ("ownerId","artifactId","monthStart",bytes)
    SELECT $1,$2,date_trunc('month',now() at time zone 'UTC')::date::text,n
    FROM (values(2000000000),(2000000000),(999999997)) q(n)`,
    [ownerId, good.id],
  );
  const a = await issue(good.id);
  const b = await issue(good.id);
  const reads = await Promise.allSettled([
    transfer(a.token),
    transfer(b.token),
  ]);
  assert.equal(reads.filter((item) => item.status === "fulfilled").length, 1);
  await assert.rejects(transfer((await issue(good.id)).token), { status: 429 });
});
