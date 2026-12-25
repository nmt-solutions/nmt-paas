import { Router } from "express";
import {
  queueHandler,
  type DeploymentQueue,
} from "../../controllers/v1/deployments/queue-deployment.js";

export default function deploymentsRouter(queue: DeploymentQueue["Service"]) {
  const router = Router();
  router.post("/queue", queueHandler(queue, false));
  router.post("/publication", queueHandler(queue, true));
  return router;
}
