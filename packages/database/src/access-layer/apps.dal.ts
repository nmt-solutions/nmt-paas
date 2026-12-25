import { and, eq, sql } from "drizzle-orm";
import { database } from "..";
import { Apps, FrameworkConfig } from "../schema";
import {
  activeAppEligibility,
  activeDeploymentEligibility,
  appSettings,
  lockOwnedApp,
} from "./app-eligibility";

export const getActiveApp = (appId: number, userId: string) =>
  database.query.Apps.findFirst({
    where: { id: appId, ...activeAppEligibility(userId) },
  });

export const getAppByRepoId = async (repoId: number, userId: string) => {
  return database.query.Apps.findFirst({
    where: { repoId, ...activeAppEligibility(userId) },
    with: {
      project: true,
    },
  });
};

/** Distinguish an owner's retired link from a repository they have never imported. */
export const hasUserAppForRepo = async (repoId: number, userId: string) =>
  Boolean(
    await database.query.Apps.findFirst({
      columns: { id: true },
      where: { repoId, createdBy: userId },
    }),
  );

export const getUserApp = async (
  appId: number,
  userId: string,
  projectId?: number,
) =>
  database.query.Apps.findFirst({
    where: { id: appId, projectId, ...activeAppEligibility(userId) },
    with: {
      project: {
        with: {
          envVars: {
            where: { createdBy: userId, resourceStatus: "active" },
            columns: {
              id: true,
              key: true,
              env: true,
              createdAt: true,
              modifiedAt: true,
            },
          },
        },
      },
      ...appSettings(userId),
      deployments: {
        where: activeDeploymentEligibility(userId),
        // The app poll can invalidate a historical window without fetching
        // its records again. Use the same database clock as the log reader.
        extras: {
          logsExpired: (deployment) =>
            sql<boolean>`coalesce(${deployment.logExpiresAt} <= statement_timestamp(), false)`,
        },
        with: {
          dispatch: {
            where: { userId },
            columns: { submissionId: true, state: true, attempts: true },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

export const getAppLatestDeployment = async (
  appId: number,
  userId: string,
  projectId?: number,
) => {
  return database.query.Deployments.findFirst({
    where: {
      appId: appId,
      ...activeDeploymentEligibility(userId),
      app: { projectId, ...activeAppEligibility(userId) },
      status: "success",
    },
    orderBy: { createdAt: "desc" },
  });
};

type BuildSettings = Pick<
  typeof FrameworkConfig.$inferInsert,
  | "rootDirectory"
  | "installCommand"
  | "buildCommand"
  | "startCommand"
  | "outputDirectory"
  | "port"
>;

export function updateApp(
  appId: number,
  userId: string,
  params: { appName: string; settings?: BuildSettings },
) {
  return database.transaction(async (tx) => {
    if (!(await lockOwnedApp(tx, appId, userId, "active"))) return false;
    if (params.settings) {
      const [updated] = await tx
        .update(FrameworkConfig)
        .set({ ...params.settings, modifiedBy: userId })
        .where(
          and(
            eq(FrameworkConfig.appId, appId),
            eq(FrameworkConfig.createdBy, userId),
            eq(FrameworkConfig.resourceStatus, "active"),
          ),
        )
        .returning({ id: FrameworkConfig.id });
      if (!updated) return false;
    }
    await tx
      .update(Apps)
      .set({ appName: params.appName, modifiedBy: userId })
      .where(eq(Apps.id, appId));
    return true;
  });
}
