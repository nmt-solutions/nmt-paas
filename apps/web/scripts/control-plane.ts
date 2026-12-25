import * as Effect from "effect/Effect";
import { recoverControlPlane } from "../src/services/control-plane-recovery";

// Only the offline custodian runs this entry point. The console and workers
// have read-only authority credentials and no recovery proof key.
async function main() {
  const [action, epoch, nodeId, ...extra] = process.argv.slice(2);
  const authority = process.env.CONTROL_AUTHORITY_DATABASE_URL;
  const database = process.env.CONTROL_DATABASE_URL;
  if (
    extra.length ||
    !action ||
    !authority ||
    (!database && action !== "fence")
  )
    throw new Error();
  const result = await Effect.runPromise(
    recoverControlPlane(
      { database: database ?? "", authority },
      nodeId
        ? { action, epoch, nodeId }
        : epoch
          ? { action, epoch }
          : { action },
    ),
  );
  process.stdout.write(JSON.stringify(result) + "\n");
}

main().catch(() => {
  console.error(
    "Recovery step refused. Check the incident, target and independent custody.",
  );
  process.exitCode = 1;
});
