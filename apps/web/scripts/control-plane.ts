import { interrupted } from "./console-input.mjs";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import { recoverControlPlane } from "../src/services/control-plane-recovery";

// Only the offline custodian runs this entry point. The console and workers
// have read-only authority credentials and no recovery proof key.
class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const main = Effect.gen(function* () {
  const [action, epoch, nodeId, ...extra] = process.argv.slice(2);
  const authority = process.env.CONTROL_AUTHORITY_DATABASE_URL;
  const database = process.env.CONTROL_DATABASE_URL;
  if (
    extra.length ||
    !action ||
    !authority ||
    (!database && action !== "fence")
  )
    return yield* new Refused();

  if (action === "reconcile" && database) {
    // The shared billing module loads the application database configuration.
    // In this offline process both legacy slots must point at the one explicit
    // recovery target. Never inherit a console database or a routable domain.
    process.env.DEV_DATABASE_URL = database;
    process.env.PROD_DATABASE_URL = database;
    process.env.BASE_DOMAIN = "recovery.invalid";
  }

  const result = yield* recoverControlPlane(
    { database: database ?? "", authority },
    nodeId ? { action, epoch, nodeId } : epoch ? { action, epoch } : { action },
  );
  process.stdout.write(JSON.stringify(result) + "\n");
  return 0;
});

process.exitCode = await Effect.runPromise(
  Effect.raceFirst(interrupted, main).pipe(
    Effect.catchCause(() =>
      Effect.sync(() => {
        console.error(
          "Recovery step refused. Check the incident, target and independent custody.",
        );
        return 1;
      }),
    ),
  ),
);
