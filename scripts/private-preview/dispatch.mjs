import express from "express";
import { once } from "node:events";
import { request } from "node:http";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { root, saveRequest } from "./engine.mjs";

export async function startApi() {
  const { openDeploymentQueue } = await import("@repo/queues");
  const { queueHandler } =
    await import("../../apps/api/src/controllers/v1/deployments/queue-deployment.ts");
  const queue = openDeploymentQueue();
  const app = express();
  app.use(express.json({ limit: "2kb" }));
  app.post("/v1/deployments/queue", queueHandler(queue, false));
  const socketPath = join(root, "run", randomUUID() + ".sock");
  const listener = app.listen(socketPath);
  await once(listener, "listening");

  async function submit(job) {
    await saveRequest(job);
    const data = JSON.stringify({ deploymentId: job.id, userId: job.userId });
    return new Promise((resolve, reject) => {
      const call = request(
        {
          socketPath,
          path: "/v1/deployments/queue",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          timeout: 6000,
        },
        (res) => {
          res.resume();
          res.once("end", () =>
            res.statusCode === 201
              ? resolve()
              : reject(Error("Queue HTTP " + res.statusCode)),
          );
        },
      );
      call.on("timeout", () => call.destroy());
      call.on("error", reject);
      call.end(data);
    });
  }

  return {
    submit,
    close: async () => {
      listener.close();
      await queue.close();
    },
  };
}
