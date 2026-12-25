import "server-only";
import { Queue, Worker } from "bullmq";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { Artifacts } from "@repo/database/schema";
import { ArtifactStore, artifactsEnabled } from "./artifact-store";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import { dispatchTask } from "./bounded-executions";
import { DefinitionUnavailable } from "./project-definitions";
import { catalog } from "./platform-catalog";
import { tasksEnabled } from "./task-attempt";
import { sweepSchedules } from "./task-schedules";

function attempt<A>(run: (signal: AbortSignal) => Promise<A>) {
  return joinedRequest({ try: run, catch: () => new DefinitionUnavailable() });
}

// Never couple a PostgreSQL transaction to a Redis connection. A crash before
// or after addBulk has the same recovery path. Replacing the notification
// fences delayed deliveries even if Redis lost every job and event.
export const publishTaskNotifications = Effect.fn("publishTaskNotifications")(
  function* (queue: Queue) {
    const batch = yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          // Stop time belongs to one execution. In particular, collecting
          // an old attempt log must not collect a waiting run's progress.
          const { free, starter, pro } = catalog.plans;
          await tx.execute(sql`
            UPDATE "ResourceStarts" SET execution=execution-'taskLog'
            WHERE ("ownerId","requestId") IN (
              SELECT s."ownerId",s."requestId" FROM "ResourceStarts" s
              JOIN "TaskAttempts" a USING ("ownerId","requestId")
              WHERE s.state='released' AND s.execution->'taskLog' IS NOT NULL
                AND a."finishedAt" + interval '24 hours' * CASE s.plan
                  WHEN 'Free' THEN ${free.logRetentionDays}::int
                  WHEN 'Starter' THEN ${starter.logRetentionDays}::int
                  WHEN 'Pro' THEN ${pro.logRetentionDays}::int
                END <= statement_timestamp()
              ORDER BY a."finishedAt" LIMIT 100 FOR UPDATE OF s SKIP LOCKED
            )
          `);
          // Expire the customer values together. The acceptance row, key
          // and release pin have a separate, longer lifetime.
          await tx.execute(sql`
          WITH expired AS (
            SELECT r."ownerId",r."runId" FROM "TaskRuns" r
            LEFT JOIN "TaskResults" t USING ("ownerId","runId")
            WHERE r.state='terminal' AND (r.payload IS NOT NULL OR t.result IS NOT NULL OR EXISTS (
              SELECT 1 FROM "TaskCheckpoints" c
              WHERE c."ownerId"=r."ownerId" AND c."runId"=r."runId"
            ))
              AND r."terminalAt" + r."retentionDays" * interval '24 hours' <= clock_timestamp()
            ORDER BY r."terminalAt" LIMIT 100 FOR UPDATE OF r SKIP LOCKED
          ), collected AS (
            DELETE FROM "TaskResults" WHERE result IS NOT NULL
              AND ("ownerId","runId") IN (SELECT * FROM expired)
          ), retired AS (
            -- Keep the private receipt. It contains no customer value and
            -- prevents a delayed writer from ever reusing this result slot.
            UPDATE "Artifacts" a SET state='removing'
            FROM "TaskResults" t JOIN expired USING ("ownerId","runId")
            WHERE a.id=t."artifactId" AND a.state='ready'
              AND a."ownerId"=t."ownerId" AND a."runId"=t."runId"
              AND a."executionId"=t."executionId" AND a.generation=t.generation
          ), progress AS (
            DELETE FROM "TaskCheckpoints" WHERE ("ownerId","runId") IN (SELECT * FROM expired)
          )
          UPDATE "TaskRuns" SET payload=NULL WHERE ("ownerId","runId") IN (SELECT * FROM expired)
        `);
          // Absolute time continues through holds, capacity waits and Redis
          // outages. Expiry needs neither an assignment nor an attempt.
          await tx.execute(sql`
          UPDATE "TaskRuns" SET state='terminal',"terminalAt"=clock_timestamp()
          WHERE ("ownerId","runId") IN (
            SELECT "ownerId","runId" FROM "TaskRuns"
            WHERE state='queued' AND deadline<=clock_timestamp()
            ORDER BY deadline LIMIT 100 FOR UPDATE SKIP LOCKED
          )
        `);
          await tx.execute(sql`
          UPDATE "TaskRuns" SET "hookState"='expired'
          WHERE ("ownerId","runId") IN (
            SELECT "ownerId","runId" FROM "TaskRuns"
            WHERE "hookState"='queued' AND (deadline<=clock_timestamp() OR payload IS NULL)
            ORDER BY deadline LIMIT 100 FOR UPDATE SKIP LOCKED
          )
        `);
          await tx.execute(sql`
          DELETE FROM "TaskRunOutbox" o USING "TaskRuns" r
          WHERE r."ownerId"=o."ownerId" AND r."runId"=o."runId"
            AND r.state<>'queued' AND r."hookState" IS DISTINCT FROM 'queued'
        `);
          await tx.execute(sql`
          INSERT INTO "TaskRunOutbox" ("ownerId","runId","dueAt")
          SELECT "ownerId","runId",coalesce((
            SELECT coalesce(a."retryAt", c."resumeAt") FROM "TaskAttempts" a
            LEFT JOIN "TaskCheckpoints" c USING ("ownerId","runId",number)
            WHERE a."ownerId"=r."ownerId" AND a."runId"=r."runId"
              AND (a."hookNumber" IS NOT NULL) = (r."hookState" IS NOT NULL)
            ORDER BY a.number DESC LIMIT 1
          ),clock_timestamp()) FROM "TaskRuns" r
          WHERE (state='queued' OR "hookState"='queued') AND deadline>clock_timestamp() AND NOT EXISTS (
            SELECT 1 FROM "TaskRunOutbox" o WHERE o."ownerId"=r."ownerId" AND o."runId"=r."runId"
          )
          ORDER BY "acceptedAt" LIMIT 100 ON CONFLICT DO NOTHING
        `);
          const result = await tx.execute<{ id: string; runId: string }>(sql`
          UPDATE "TaskRunOutbox" SET "notificationId"=gen_random_uuid(),
            "dueAt"=clock_timestamp()+interval '30 seconds'
          WHERE ("ownerId","runId") IN (
            SELECT o."ownerId",o."runId" FROM "TaskRunOutbox" o
            JOIN "TaskRuns" r USING ("ownerId","runId")
            WHERE (r.state='queued' OR r."hookState"='queued') AND r.deadline>clock_timestamp() AND o."dueAt" <= clock_timestamp()
              AND NOT EXISTS (
                SELECT 1 FROM "TaskAttempts" a
                LEFT JOIN "TaskCheckpoints" c USING ("ownerId","runId",number)
                WHERE a."ownerId"=r."ownerId" AND a."runId"=r."runId"
                  AND (a."hookNumber" IS NOT NULL) = (r."hookState" IS NOT NULL)
                  AND coalesce(a."retryAt", c."resumeAt") > clock_timestamp()
              )
            ORDER BY o."dueAt" LIMIT 100 FOR UPDATE OF o SKIP LOCKED
          ) RETURNING "notificationId" AS id,"runId"
        `);
          return result.rows;
        }),
      catch: () => new DefinitionUnavailable(),
    }).pipe(Effect.uninterruptible);
    if (!batch.length) return;
    // The handshake can retry indefinitely. Only start a mutation once it
    // succeeds, then join each bounded Redis command before releasing the queue.
    const publish = Effect.gen(function* () {
      yield* Effect.tryPromise({
        try: () => queue.waitUntilReady(),
        catch: () => new DefinitionUnavailable(),
      });
      yield* attempt(() =>
        queue.addBulk(
          batch.map(({ id, runId }) => ({
            name: "dispatch",
            data: id,
            opts: { jobId: runId, removeOnComplete: true, removeOnFail: true },
          })),
        ),
      );
      // BullMQ retains the first payload for an ID. Refresh backlogged jobs
      // in place. Workers must still pass the current PostgreSQL claim.
      yield* Effect.forEach(
        batch,
        ({ runId, id }) =>
          Effect.gen(function* () {
            const job = yield* attempt(() => queue.getJob(runId));
            if (job && job.data !== id) {
              yield* attempt(() => job.updateData(id));
            }
          }),
        { concurrency: 10, discard: true },
      );
    });
    yield* publish.pipe(Effect.timeout("3 seconds"));
  },
);

// An expired run retires its own object in the same transaction.
// Keep the bytes charged until storage confirms removal. Abandoned guest
// writes cannot publish after their deadline or replace a pinned result.
export const collectExpiredResults = Effect.fn("collectExpiredResults")(
  function* () {
    const store = yield* ArtifactStore;
    const pending = yield* attempt(async () => {
      // Lock before invalidating an abandoned write. A concurrent final
      // lease check may still be committing the result and its receipt.
      return database
        .update(Artifacts)
        .set({ state: "removing" })
        .where(
          sql`${Artifacts.id} in (
            select a.id from "Artifacts" a
            where a."runId" is not null and (
              a.state='removing' or
              (a.state='uploading' and a."expiresAt" <= clock_timestamp())
            ) and not exists (
              select 1 from "TaskResults" t
              join "TaskRuns" r using ("ownerId","runId")
              where t."artifactId"=a.id and (
                a.state <> 'removing' or r.state <> 'terminal' or r.payload is not null
                or r."terminalAt" + r."retentionDays" * interval '24 hours' > clock_timestamp()
                or (r."ownerId",r."runId",r."projectId",r."environmentId",r."serviceId",t."executionId",t.generation)
                  is distinct from (a."ownerId",a."runId",a."projectId",a."environmentId",a."serviceId",a."executionId",a.generation)
              )
            )
            order by random() limit 10 for update skip locked
          )`,
        )
        .returning();
    });
    for (const file of pending) {
      // An interrupted or uncertain delete keeps the exact manifest charged.
      yield* attempt((signal) => store.remove(file, signal)).pipe(
        Effect.andThen(() =>
          attempt(async () =>
            database
              .update(Artifacts)
              .set({ state: "removed" })
              .where(
                and(eq(Artifacts.id, file.id), eq(Artifacts.state, file.state)),
              ),
          ),
        ),
        Effect.ignore,
      );
    }
  },
  Effect.provide(ArtifactStore.layer),
);

const redisConnection = Schema.Struct({
  REDIS_HOST: Schema.NonEmptyString,
  REDIS_PORT: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 65535 }),
  ),
  REDIS_PASSWORD: Schema.NonEmptyString,
});
const unavailable = () =>
  console.warn("Task delivery is unavailable. Queued runs are saved.");

export const taskWorker = Effect.fn("taskWorker")(function* () {
  if (!tasksEnabled) return;
  const config = yield* Schema.decodeUnknownEffect(redisConnection)(
    process.env,
  );
  const connection = {
    host: config.REDIS_HOST,
    port: config.REDIS_PORT,
    password: config.REDIS_PASSWORD,
  };
  if (artifactsEnabled) {
    yield* collectExpiredResults().pipe(
      Effect.catch(() =>
        Effect.sync(() =>
          console.warn("Result cleanup unavailable. Retrying."),
        ),
      ),
      Effect.repeat(Schedule.spaced("30 seconds")),
      Effect.forkScoped,
    );
  }
  // A Redis outage must not stop PostgreSQL from advancing due schedules.
  yield* sweepSchedules().pipe(
    Effect.catch(() =>
      Effect.sync(() => console.warn("Schedule check failed. Retrying.")),
    ),
    Effect.repeat(Schedule.spaced("1 second")),
    Effect.forkScoped,
  );
  const queue = yield* Effect.acquireRelease(
    Effect.sync(() =>
      new Queue("task-runs", {
        connection: {
          ...connection,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 1000,
          commandTimeout: 1500,
        },
      }).on("error", unavailable),
    ),
    (queue) => Effect.promise(() => queue.close()),
  );
  const shutdown = new AbortController();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      new Worker(
        "task-runs",
        async (job) => {
          if (job.name === "dispatch") {
            await Effect.runPromise(dispatchTask(job.data), {
              signal: shutdown.signal,
            });
          }
        },
        { connection, concurrency: 4 },
      ).on("error", unavailable),
    ),
    (worker) =>
      Effect.promise(async () => {
        // BullMQ waits for active processors. Interrupt host I/O first and
        // leave any committed assignment to the generation-aware reconciler.
        shutdown.abort();
        await worker.close();
      }),
  );
  while (true) {
    yield* publishTaskNotifications(queue).pipe(
      Effect.catch(() => Effect.sync(unavailable)),
    );
    yield* Effect.sleep("1 second");
  }
}, Effect.scoped);
