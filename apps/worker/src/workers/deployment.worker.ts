import { Worker } from "bullmq";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import { workerConnection } from "@repo/redis/connection";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import { createProductionExecutor } from "../deployment/production-executor.js";

// Neither cleanup spelling is a queue operation. Only the local operator
// command may recover artifacts belonging to an already retired app.
const delivery = Schema.Struct({
  userId: Schema.NonEmptyString,
  deploymentId: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  operation: Schema.optionalKey(Schema.Literal("publish")),
});

class WorkerUnavailable extends Data.TaggedError("WorkerUnavailable") {}

const acquire = Effect.gen(function* () {
  // Each subsequent claim checks the fence again through the pool.
  yield* Effect.tryPromise({
    try: () => database.execute(sql`select 1`),
    catch: () => new WorkerUnavailable(),
  }).pipe(Effect.uninterruptible);
  const execute = yield* Effect.acquireRelease(
    Effect.sync(createProductionExecutor),
    (executor) => executor.shutdown,
  );
  const shutdown = new AbortController();
  return yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        new Worker<unknown>(
          "deployment-queue",
          async (job) => {
            const request = Schema.decodeUnknownOption(delivery, {
              onExcessProperty: "error",
            })(job.data);
            if (request._tag === "None")
              throw new Error("Invalid deployment delivery");
            return execute(request.value, shutdown.signal);
          },
          { connection: workerConnection, concurrency: 5 },
        ).on("error", () => console.error("Deployment queue unavailable.")),
      catch: () => new WorkerUnavailable(),
    }),
    (worker) =>
      Effect.promise(async () => {
        shutdown.abort();
        // Closing without force waits for processors and their compensations.
        await worker.close();
      }),
  );
});

class DeploymentConsumer extends Context.Service<
  DeploymentConsumer,
  Effect.Success<typeof acquire>
>()("worker/DeploymentConsumer") {
  static readonly layer = Layer.effect(DeploymentConsumer, acquire);
}

export const serveDeployments = Effect.gen(function* () {
  const worker = yield* DeploymentConsumer;
  yield* Effect.tryPromise({
    try: () => worker.waitUntilReady(),
    catch: () => new WorkerUnavailable(),
  });
  yield* Effect.logInfo("Deployment worker started");
  yield* Effect.never;
}).pipe(Effect.provide(DeploymentConsumer.layer));

// Embedders can start a fresh consumer after the previous one has drained.
export async function startDeploymentWorker() {
  const runtime = ManagedRuntime.make(DeploymentConsumer.layer);
  try {
    const worker = await runtime.runPromise(DeploymentConsumer);
    return { worker, close: () => runtime.dispose() };
  } catch {
    await runtime.dispose();
    throw new WorkerUnavailable();
  }
}
