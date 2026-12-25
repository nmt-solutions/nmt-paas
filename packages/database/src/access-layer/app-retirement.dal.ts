import { and, eq } from "drizzle-orm";
import { database } from "..";
import { Apps } from "../schema";
import { retireAppVisibility } from "./retirement-visibility";
import { lockOwnedApp } from "./app-eligibility";

export const getOwnedAppRetirement = (
  appId: number,
  userId: string,
  projectId?: number,
) =>
  database.query.Apps.findFirst({
    where: { id: appId, projectId, createdBy: userId, project: { userId } },
    columns: {
      id: true,
      appName: true,
      resourceStatus: true,
      retirement: true,
    },
  });

export async function deactivateOwnedApp(appId: number, userId: string) {
  return database.transaction(async (tx) => {
    const app = await lockOwnedApp(tx, appId, userId, "retirement");
    if (!app) return undefined;
    await retireAppVisibility(tx, app, userId);
    return tx.query.Deployments.findMany({
      where: { appId, userId, createdBy: userId },
      columns: { id: true },
    });
  });
}

export const saveAppRetirementCleanup = (
  appId: number,
  userId: string,
  complete: boolean,
) =>
  database.transaction(async (tx) => {
    const app = await lockOwnedApp(tx, appId, userId, "retirement");
    if (app?.resourceStatus !== "inactive") return;
    await tx
      .update(Apps)
      .set({
        retirement: complete
          ? { status: "complete", message: "Owned runtime cleanup complete." }
          : {
              status: "pending",
              message: "Runtime cleanup incomplete. Retry cleanup to recover.",
            },
        modifiedBy: userId,
      })
      .where(
        and(
          eq(Apps.id, appId),
          eq(Apps.createdBy, userId),
          eq(Apps.resourceStatus, "inactive"),
        ),
      );
  });
