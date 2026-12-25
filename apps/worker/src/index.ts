import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { shutdown } from "./shutdown.js";
import { serveDeployments } from "./workers/deployment.worker.js";

const serve = Effect.gen(function* () {
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => database.$client.end()),
  );
  yield* serveDeployments;
});

await Effect.runPromise(
  Effect.raceFirst(shutdown, Effect.scoped(serve)).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        console.error("Deployment worker unavailable.");
        process.exitCode = 1;
      }),
    ),
  ),
);
