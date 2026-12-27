import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function packWorker(outfile, database = {}) {
  return packManagement("worker.mjs", outfile, database);
}

export async function packSourceBroker(outfile) {
  return packManagement("source-broker.mjs", outfile);
}

export async function packBridgeCheck(outfile) {
  return packManagement("check-bridge.mjs", outfile);
}

async function packManagement(entry, outfile, database = {}) {
  const source = (path) =>
    fileURLToPath(new URL("../../packages/" + path, import.meta.url));
  await build({
    define: {
      productionDatabase: JSON.stringify({
        name: database.name,
        cluster: database.cluster,
        epoch: database.epoch,
      }),
    },
    // Bundle this checkout's sources, even on a clean runner without dist/.
    alias: {
      "@repo/database/drizzle-orm": source("database/src/drizzle.ts"),
      "@repo/database": source("database/src"),
      "@repo/api-sdk": source("api-sdk/src"),
      "@repo/redis": source("redis/src"),
      "@repo/queues": source("queues/src"),
      "@nmt/jobs": source("jobs/src"),
    },
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    tsconfig: fileURLToPath(
      new URL("../../apps/web/tsconfig.json", import.meta.url),
    ),
    bundle: true,
    minify: false,
    platform: "node",
    target: "node26",
    format: "cjs",
    conditions: ["react-server"],
    outfile,
    logLevel: "error",
  });
}
