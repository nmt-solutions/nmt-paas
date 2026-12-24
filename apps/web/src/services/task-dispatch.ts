import "server-only";
import { Queue, Worker } from "bullmq";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { Artifacts } from "@repo/database/schema";
import { ArtifactStore, artifactsEnabled } from "./artifact-store";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import { dispatchTask } from "./bounded-executions";
import { DefinitionUnavailable } from "./project-definitions";
import { tasksEnabled } from "./task-attempt";
import { sweepSchedules } from "./task-schedules";

// Never couple a PostgreSQL transaction to a Redis connection. A crash before
// or after addBulk has the same recovery path. Replacing the notification
// fences delayed deliveries even if Redis lost every job and event.
export const publishTaskNotifications = Effect.fn("publishTaskNotifications")(
  function* (queue: Queue) {
    const batch = yield* Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          // Expire the customer values together. The acceptance row, key
          // and release pin have a separate, longer lifetime.
          await tx.execute(sql`
          WITH expired AS (
            SELECT r."ownerId",r."runId" FROM "TaskRuns" r
            LEFT JOIN "TaskResults" t USING ("ownerId","runId")
            WHERE r.state='terminal' AND (r.payload IS NOT NULL OR t."runId" IS NOT NULL OR EXISTS (
              SELECT 1 FROM "TaskCheckpoints" c
              WHERE c."ownerId"=r."ownerId" AND c."runId"=r."runId"
            ))
              AND r."terminalAt" + r."retentionDays" * interval '24 hours' <= clock_timestamp()
            ORDER BY r."terminalAt" LIMIT 100 FOR UPDATE OF r SKIP LOCKED
          ), collected AS (
            DELETE FROM "TaskResults" WHERE ("ownerId","runId") IN (SELECT * FROM expired)
            RETURNING "artifactId","ownerId","runId"
          ), retired AS (
            UPDATE "Artifacts" a SET state='removing' FROM collected c
            WHERE a.id=c."artifactId" AND a."ownerId"=c."ownerId" AND a."runId"=c."runId"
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
    });
    if (!batch.length) return;
    // Bound even the initial Redis handshake. Database expiry and recovery
    // must keep progressing during an outage. Late adds carry stale IDs.
    yield* Effect.tryPromise({
      try: async (signal) => {
        await queue.addBulk(
          batch.map(({ id, runId }) => ({
            name: "dispatch",
            data: id,
            opts: { jobId: runId, removeOnComplete: true, removeOnFail: true },
          })),
        );
        // BullMQ ignores a duplicate job ID, including its new data. Refresh
        // a backlogged job in place so it keeps its position with a usable ID.
        // A worker that already took the old ID still has to pass the DB claim.
        signal.throwIfAborted();
        await Promise.all(
          batch.map(async ({ runId, id }) => {
            const job = await queue.getJob(runId);
            if (!job || job.data === id) return;
            signal.throwIfAborted();
            await job.updateData(id);
          }),
        );
      },
      catch: () => new DefinitionUnavailable(),
    }).pipe(Effect.timeout("3 seconds"));
  },
);

// An expired receipt retires its own object in the same transaction.
// Keep the bytes charged until storage confirms removal. Abandoned guest
// writes cannot publish after their deadline or replace a pinned result.
export const collectExpiredResults = Effect.fn("collectExpiredResults")(
  function* () {
    const store = yield* ArtifactStore;
    yield* Effect.tryPromise({
      try: async () => {
        // Lock before invalidating an abandoned write. A concurrent final
        // lease check may still be committing the result and its receipt.
        const pending = await database
          .update(Artifacts)
          .set({ state: "removing" })
          .where(
            sql`${Artifacts.id} in (
            select a.id from "Artifacts" a
            where a."runId" is not null and (
              a.state='removing' or
              (a.state='uploading' and a."expiresAt" <= clock_timestamp())
            ) and not exists (select 1 from "TaskResults" t where t."artifactId"=a.id)
            order by random() limit 10 for update skip locked
          )`,
          )
          .returning();
        for (const file of pending) {
          try {
            await store.remove(file);
            await database
              .update(Artifacts)
              .set({ state: "removed" })
              .where(
                and(eq(Artifacts.id, file.id), eq(Artifacts.state, file.state)),
              );
          } catch {
            // Leave this exact manifest pending for the next sweep.
            continue;
          }
        }
      },
      catch: () => new DefinitionUnavailable(),
    });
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
          connectTimeout: 1000,
          commandTimeout: 1500,
        },
      }).on("error", unavailable),
    ),
    (queue) => Effect.promise(() => queue.close()),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      new Worker(
        "task-runs",
        async (job) => {
          if (job.name === "dispatch") {
            await Effect.runPromise(dispatchTask(job.data));
          }
        },
        { connection, concurrency: 4 },
      ).on("error", unavailable),
    ),
    (worker) => Effect.promise(() => worker.close()),
  );
  while (true) {
    yield* publishTaskNotifications(queue).pipe(
      Effect.catch(() => Effect.sync(unavailable)),
    );
    yield* Effect.sleep("1 second");
  }
}, Effect.scoped);

const runtime = globalThis as typeof globalThis & {
  taskWorkerStarted?: boolean;
};
export function startTaskWorker() {
  if (!tasksEnabled || runtime.taskWorkerStarted) return;
  runtime.taskWorkerStarted = true;
  const worker = Effect.runFork(
    taskWorker().pipe(Effect.catch(() => Effect.sync(unavailable))),
  );
  const stop = () => Effect.runFork(Fiber.interrupt(worker));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
