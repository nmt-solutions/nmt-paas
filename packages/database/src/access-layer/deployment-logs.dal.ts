import { sql, type InferInsertModel } from "drizzle-orm";
import { database } from "..";

import { DeploymentLogs } from "../tables/deployment";
import {
  activeAppEligibility,
  activeDeploymentEligibility,
  writeOwnedDeployment,
} from "./app-eligibility";
import { DEPLOYMENT_LOG_MESSAGE_CHARACTERS } from "./deployment-log-limits";

export type LogSelection = {
  projectId?: number;
  appId: number;
  deploymentId: number;
  userId: string;
};

function logSelection(input: LogSelection) {
  return {
    id: input.deploymentId,
    appId: input.appId,
    ...activeDeploymentEligibility(input.userId),
    app: { projectId: input.projectId, ...activeAppEligibility(input.userId) },
  };
}

export const getLogDeployment = (input: LogSelection) =>
  database.query.Deployments.findFirst({
    columns: { id: true, status: true },
    where: logSelection(input),
  });

export const readDeploymentLogs = async (
  input: LogSelection & {
    limit: number;
    before?: number;
    after?: number;
  },
) => {
  // Authorize the deployment and read the page in one statement. Builder
  // identities on individual lines are provenance, not an access grant.
  const deployment = await database.query.Deployments.findFirst({
    columns: { id: true },
    where: logSelection(input),
    with: {
      deploymentLogs: {
        columns: { id: true },
        where: {
          resourceStatus: "active",
          id: { lt: input.before, gt: input.after },
        },
        extras: {
          message: (log) =>
            sql<string>`left(${log.message}, ${DEPLOYMENT_LOG_MESSAGE_CHARACTERS})`,
          truncated: (log) =>
            sql<boolean>`length(${log.message}) > ${DEPLOYMENT_LOG_MESSAGE_CHARACTERS}`,
        },
        orderBy: { id: input.after === undefined ? "desc" : "asc" },
        limit: input.limit + 1,
      },
    },
  });
  if (!deployment) return undefined;
  const rows = deployment.deploymentLogs;
  const logs = rows.slice(0, input.limit);
  if (input.after === undefined) logs.reverse();
  return {
    logs,
    hasMore: rows.length > input.limit,
    oldestCursor: logs[0]?.id ?? null,
    newestCursor: logs.at(-1)?.id ?? null,
  };
};

export const createDeploymentLogs = (
  params: InferInsertModel<typeof DeploymentLogs> & {
    ownerId?: string;
    cleanup?: boolean;
  },
) =>
  writeOwnedDeployment(
    params.deploymentId,
    params.ownerId ?? params.createdBy,
    params.cleanup ? "cleanup" : "log",
    async (tx) =>
      tx.insert(DeploymentLogs).values({
        deploymentId: params.deploymentId,
        message: params.message,
        createdBy: params.createdBy,
      }),
  );
