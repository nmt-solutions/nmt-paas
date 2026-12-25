import { database } from "..";
import { eq, InferInsertModel } from "drizzle-orm";
import { Deployments, type DeploymentCleanup } from "../schema";
import {
  activeAppEligibility,
  appSettings,
  writeOwnedDeployment,
} from "./app-eligibility";

export const getDeployment = async (deploymentId: number, userId: string) => {
  const deployment = await database.query.Deployments.findFirst({
    where: {
      id: deploymentId,
      controlFenced: false,
      userId,
      createdBy: userId,
      resourceStatus: "active",
      app: activeAppEligibility(userId),
    },
    with: {
      dispatch: {
        where: { userId },
        columns: { state: true },
      },
      app: {
        with: appSettings(userId),
      },
    },
  });
  if (!deployment) return undefined;

  // Publication and cleanup still need historical deployments. Only ordinary
  // execution must be the current, unfinished operation.
  const { dispatch, generation, app } = deployment;
  const canExecute =
    generation === app?.desiredGeneration &&
    !deployment.executionComplete &&
    (generation === 0 || Boolean(dispatch)) &&
    dispatch?.state !== "rejected";
  return { ...deployment, canExecute };
};

// Operator cleanup only: expose the recorded ledger and its coordination/start
// identity, never app configuration, environment, logs or deploy/publication data.
// No lifecycle filter is relaxed on the ordinary deployment reader.
export const getRecordedDeploymentCleanup = async (
  deploymentId: number,
  userId: string,
) => {
  const record = await database.query.Deployments.findFirst({
    where: {
      id: deploymentId,
      controlFenced: false,
      userId,
      createdBy: userId,
      app: { createdBy: userId, project: { userId, createdBy: userId } },
    },
    columns: { appId: true, userId: true, status: true, cleanup: true },
  });
  return record?.cleanup ? record : undefined;
};

export const createDeployment = async (
  params: InferInsertModel<typeof Deployments>,
) => {
  const [deployment] = await database
    .insert(Deployments)
    .values(params)
    .returning();

  return deployment;
};

export const updateDeployment = (
  params: Pick<typeof Deployments.$inferSelect, "id" | "status"> & {
    executionComplete?: true;
  },
  updatedBy: string,
) =>
  writeOwnedDeployment(params.id, updatedBy, "status", async (tx) =>
    tx
      .update(Deployments)
      .set({
        status: params.status,
        executionComplete: params.executionComplete,
        modifiedBy: updatedBy,
      })
      .where(eq(Deployments.id, params.id)),
  );

export const saveDeploymentCleanup = (
  id: number,
  cleanup: DeploymentCleanup,
  updatedBy: string,
) =>
  writeOwnedDeployment(id, updatedBy, "cleanup", async (tx) =>
    tx
      .update(Deployments)
      .set({ cleanup, modifiedBy: updatedBy })
      .where(eq(Deployments.id, id)),
  );
