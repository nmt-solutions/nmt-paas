import { Worker, type ConnectionOptions } from "bullmq";
import * as Schema from "effect/Schema";
import {
  deploymentDelivery,
  type DeploymentRequest,
} from "../deployment/execute-deployment.js";

const decode = Schema.decodeUnknownOption(deploymentDelivery, {
  onExcessProperty: "error",
});

export function consumeDeployments(
  connection: ConnectionOptions,
  execute: (
    request: DeploymentRequest,
    signal: AbortSignal,
  ) => Promise<unknown>,
  signal: AbortSignal,
) {
  return new Worker<unknown>(
    "deployment-queue",
    async (job) => {
      const request = decode(job.data);
      if (request._tag === "None")
        throw new Error("Invalid deployment delivery");
      return execute(request.value, signal);
    },
    { connection, concurrency: 5 },
  ).on("error", () => console.error("Deployment queue unavailable."));
}
