import { writeFileSync } from "node:fs";
import { checkConnections } from "./connections.mjs";
import {
  appZone,
  productionCallback,
} from "../../apps/web/src/config/production-sites";
import {
  productionWorkerBlockers,
  productionWorkerConnectionBlockers,
} from "../../apps/web/src/services/production-readiness";

// A successful database checkout and worker startup precede the health marker.
async function main() {
  const args = process.argv.slice(2);
  const checking = args.length === 1 && args[0] === "--check-connections";
  if (args.length && !checking) throw Error("Unknown worker command.");

  // The database package reads the site when it loads. Use the same pinned
  // addresses as the console and reject conflicting host settings.
  process.env.BASE_DOMAIN ??= appZone;
  process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI ??= productionCallback;
  const { start } = await import("../../apps/web/src/services/recovery");
  const blockers = checking
    ? productionWorkerConnectionBlockers(process.env)
    : productionWorkerBlockers(process.env);
  if (blockers.length) {
    for (const reason of blockers) console.error("Blocked · " + reason);
    process.exitCode = 1;
    return;
  }
  await checkConnections(productionDatabase, process.env);
  if (checking) {
    console.log("Worker connections verified. No jobs started.");
    return;
  }
  const recovery = await start();
  recovery.root.addObserver(() => process.exit(1));
  writeFileSync("/run/nmt-recovery/ready", String(process.pid));
}

main().catch(() => {
  console.error("Production recovery could not start.");
  process.exit(1);
});
