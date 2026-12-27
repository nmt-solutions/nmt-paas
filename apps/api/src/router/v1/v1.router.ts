import { nodeRouter } from "./node.router.js";
import { Router } from "express";
import healthRouter from "./health.router.js";
import { requireApiAuth } from "../../controllers/v1/authentication/auth.js";
import deploymentsRouter from "./deployments.router.js";

import logsRouter from "./logs.router.js";
import appsRouter from "./apps.router.js";
import { docker } from "../../docker/docker.js";
import { initializationRouter } from "./initialization.router.js";

import type { DeploymentQueue } from "../../controllers/v1/deployments/queue-deployment.js";

export default function createRouter(queue: DeploymentQueue["Service"]) {
  const v1Router = Router();

  v1Router.use("/health", healthRouter);
  v1Router.use(requireApiAuth);
  v1Router.use("/deployments", deploymentsRouter(queue));

  v1Router.use("/node", nodeRouter(docker));
  v1Router.use("/logs", logsRouter);
  v1Router.use("/apps", appsRouter);
  v1Router.use("/initialization", initializationRouter(docker));

  return v1Router;
}
