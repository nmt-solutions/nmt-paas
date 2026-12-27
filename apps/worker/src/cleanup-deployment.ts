import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { step, failure } from "./deployment/operations.js";
import { safeDiagnosticError } from "./services/diagnostics.js";
import { shutdown } from "./shutdown.js";

const target = [
  Schema.String.check(
    Schema.isPattern(/^[1-9]\d*$/),
    Schema.makeFilter((id) => Number.isSafeInteger(Number(id))),
  ),
  Schema.String.check(Schema.isPattern(/\S/)),
] as const;
const argumentsSchema = Schema.Union([
  Schema.Tuple(target),
  Schema.Tuple([...target, Schema.Literal("--status")]),
]);

// Operator-only command. Take the same app turn as retirement and execution,
// including when reading status after an interrupted removal.
const cleanup = Effect.gen(function* () {
  const [id, userId, mode] = yield* Schema.decodeUnknownEffect(argumentsSchema)(
    process.argv.slice(2),
  ).pipe(
    Effect.mapError(() =>
      failure(
        new Error(
          "Usage: npm run cleanup:deployment --workspace=worker -- <deployment-id> <owner-user-id> [--status]",
        ),
      ),
    ),
  );
  const deploymentId = Number(id);
  yield* Effect.acquireRelease(
    step(() => import("@repo/database")),
    ({ database }) => Effect.promise(() => database.$client.end()),
  );

  const { getRecordedDeploymentCleanup } = yield* step(
    () => import("@repo/database/access-layer/deployment.dal"),
  );
  if (mode === "--status") {
    const { withAppLifecycle } = yield* step(
      () => import("@repo/database/access-layer/lifecycle"),
    );
    const read = step(() => getRecordedDeploymentCleanup(deploymentId, userId));
    const missing = failure(
      new Error("Deployment not found for cleanup owner"),
    );
    const saved = yield* read;
    if (!saved) return yield* missing;
    const current = yield* withAppLifecycle(saved.appId, read);
    if (!current || current.appId !== saved.appId) return yield* missing;
    console.log(
      JSON.stringify({
        deploymentId,
        status: current.status,
        cleanup: current.cleanup,
      }),
    );
    return 0;
  }

  const { createProductionExecutor } = yield* step(
    () => import("./deployment/production-executor.js"),
  );
  const executeDeployment = yield* Effect.acquireRelease(
    Effect.sync(() => createProductionExecutor(getRecordedDeploymentCleanup)),
    (executor) => executor.shutdown,
  );
  const result = yield* step((signal) =>
    executeDeployment({ userId, deploymentId, operation: "cleanup" }, signal),
  );
  console.log(
    `Deployment ${id}: cleanup ${result?.status ?? "unknown"}. Runtime-start outcome unchanged.`,
  );
  return result?.status === "complete" ? 0 : 2;
});

process.exitCode = await Effect.runPromise(
  Effect.raceFirst(shutdown.pipe(Effect.as(1)), Effect.scoped(cleanup)).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(safeDiagnosticError(error, "Cleanup recovery failed"));
        return 1;
      }),
    ),
  ),
);
