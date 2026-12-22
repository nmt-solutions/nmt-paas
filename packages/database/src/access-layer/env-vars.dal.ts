import { and, eq } from "drizzle-orm";
import { database } from "..";
import { AppEnv, EnvVars } from "../schema";
import { lockOwnedApp } from "./app-eligibility";

export function createEnvVar(
  appId: number,
  userId: string,
  variable: Pick<
    typeof EnvVars.$inferInsert,
    "projectId" | "key" | "encryptedValue" | "env"
  >,
) {
  return database.transaction(async (tx) => {
    const app = await lockOwnedApp(tx, appId, userId, "active");
    if (!app || app.projectId !== variable.projectId) return false;
    await tx.insert(EnvVars).values({ ...variable, createdBy: userId });
    return true;
  });
}

export const getEnvVars = async (
  projectId: number,
  env: (typeof AppEnv.enumValues)[number],
  userId: string,
) => {
  const project = await database.query.Projects.findFirst({
    columns: { id: true },
    where: { id: projectId, userId, resourceStatus: "active" },
    with: {
      envVars: {
        columns: { key: true, encryptedValue: true },
        where: { env, createdBy: userId, resourceStatus: "active" },
      },
    },
  });
  if (!project) throw new Error("Project not found");
  return project.envVars;
};

export function deactivateEnvVar(appId: number, id: number, userId: string) {
  return database.transaction(async (tx) => {
    const app = await lockOwnedApp(tx, appId, userId, "active");
    if (!app) return false;
    const [removed] = await tx
      .update(EnvVars)
      .set({ resourceStatus: "inactive", modifiedBy: userId })
      .where(
        and(
          eq(EnvVars.id, id),
          eq(EnvVars.projectId, app.projectId),
          eq(EnvVars.createdBy, userId),
          eq(EnvVars.resourceStatus, "active"),
        ),
      )
      .returning({ id: EnvVars.id });
    return Boolean(removed);
  });
}
