import { start } from "../../apps/web/src/services/recovery";
import { writeFileSync } from "node:fs";
import { checkConnections } from "./connections.mjs";
import { productionRuntimeBlockers } from "../../apps/web/src/services/production-readiness";

// A successful database checkout and worker startup precede the health marker.
async function main() {
  if (productionRuntimeBlockers(process.env).length) {
    throw Error("Worker settings incomplete.");
  }
  await checkConnections(productionDatabase, process.env);
  const recovery = await start();
  recovery.root.addObserver(() => process.exit(1));
  writeFileSync("/run/nmt-recovery/ready", String(process.pid));
}

main().catch(() => {
  console.error("Production recovery could not start.");
  process.exit(1);
});
