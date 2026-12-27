import express from "express";
import * as Effect from "effect/Effect";
import env from "./env/vars.js";
import { DeploymentQueue } from "./controllers/v1/deployments/queue-deployment.js";
import v1Router from "./router/v1/v1.router.js";
import { hostRequests } from "./models/host-request.js";

const serve = Effect.gen(function* () {
  const queue = yield* DeploymentQueue;
  const requests = hostRequests();
  const app = express();
  app.use(requests.register);
  app.use("/api/v1", v1Router(queue));

  const server = yield* Effect.acquireRelease(
    Effect.sync(() => app.listen(env.variables.API_APP_PORT, "127.0.0.1")),
    (server) =>
      Effect.promise(async () => {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        await requests.drain();
      }),
  );
  yield* Effect.callback<void, Error>((resume) => {
    const stop = () => finish(Effect.void);
    const failed = () =>
      finish(Effect.fail(new Error("API server unavailable")));
    function remove() {
      server.off("error", failed);
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    function finish(result: Effect.Effect<void, Error>) {
      remove();
      resume(result);
    }
    server.once("error", failed);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return Effect.sync(remove);
  });
});

await Effect.runPromise(
  serve.pipe(
    Effect.scoped,
    Effect.provide(DeploymentQueue.layer),
    Effect.catch(() =>
      Effect.sync(() => {
        console.error("API server unavailable.");
        process.exitCode = 1;
      }),
    ),
  ),
);
