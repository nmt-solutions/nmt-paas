import { withAppLifecycleLock } from "@repo/database/access-layer/app-retirement.dal";
import { createDeploymentExecutor } from "./execute-deployment.js";
import {
  getDeployment,
  getRecordedDeploymentCleanup,
  updateDeployment,
  saveDeploymentCleanup,
} from "@repo/database/access-layer/deployment.dal";
import { createDeploymentLogs } from "@repo/database/access-layer/deployment-logs.dal";
import {
  getPublication,
  recordPublication,
  updatePublication,
} from "@repo/database/access-layer/deployment-publication.dal";
import {
  createBuilderContainer,
  executeCommand,
  getDocker,
  getLocalDocker,
} from "../services/docker.js";
import { getCloneSource } from "../services/github.js";
import { registerLegacyDiagnostics } from "../services/env-vars.js";
import env from "../env/vars.js";

// One instance per process shares app coordination for execution and recovery.
// Importing this adapter does not register a queue consumer.
export const executeDeployment = createDeploymentExecutor({
  hostedZones: [env.variables.BASE_DOMAIN.toLowerCase().replace(/\.$/, "")],
  withAppLifecycleLock,
  getDeployment,
  getRecordedDeploymentCleanup,
  updateDeployment,
  saveDeploymentCleanup,
  getPublication,
  recordPublication,
  updatePublication,
  createDeploymentLogs,
  getDocker,
  getCleanupDocker: async () => getLocalDocker(),
  createBuilderContainer,
  executeCommand,
  getCloneSource,
  registerLegacyDiagnostics,
  registry: {
    username: env.variables.GITHUB_USER_NAME,
    password: env.variables.GITHUB_PAT,
  },
});
