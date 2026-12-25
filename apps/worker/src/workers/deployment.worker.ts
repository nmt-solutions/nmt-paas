import { Worker } from "bullmq";
import type { DeploymentRequest } from "../deployment/execute-deployment.js";
import { executeDeployment } from "../deployment/production-executor.js";
import { redis } from "@repo/redis";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import { safeDiagnosticError } from "../services/diagnostics.js";

// Do not even reserve a Redis job until this process has current authority.
// Each subsequent deployment claim checks the fence again through the pool.
await database.execute(sql`select 1`);

export const worker = new Worker<DeploymentRequest>(
  "deployment-queue",

  async (job) => executeDeployment(job.data),

  {
    connection: redis as object,
    concurrency: 5,
  },
);

worker.on("error", (error) => {
  console.error("Deployment worker error:", safeDiagnosticError(error));
});

console.log("Deployment worker started");
