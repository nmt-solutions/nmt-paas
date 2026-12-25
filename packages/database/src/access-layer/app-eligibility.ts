import { and, eq, isNotNull, or } from "drizzle-orm";
import { database } from "..";
import { Apps, Deployments, Projects } from "../schema";

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

// For queries joining deployment -> app -> project. Never carry an owner
// between requests in connection state or infer access from a dispatch alone.
export function activeDeploymentScope(
  userId: string | typeof Deployments.userId,
) {
  return and(
    eq(Deployments.userId, userId),
    eq(Deployments.createdBy, userId),
    eq(Deployments.resourceStatus, "active"),
    eq(Apps.createdBy, userId),
    eq(Apps.resourceStatus, "active"),
    eq(Projects.userId, userId),
    eq(Projects.resourceStatus, "active"),
  );
}

// Worker output can arrive after a lifecycle change. Hold the ownership
// chain through the write, without keeping a transaction open during I/O.
export function writeOwnedDeployment<A>(
  deploymentId: number,
  userId: string,
  purpose: "status" | "log" | "publication" | "cleanup",
  write: (tx: Transaction) => Promise<A>,
) {
  return database.transaction(async (tx) => {
    // Operator recovery may finish a previously recorded ledger after retirement.
    const recorded =
      purpose === "cleanup"
        ? and(
            eq(Deployments.userId, userId),
            eq(Deployments.createdBy, userId),
            eq(Apps.createdBy, userId),
            eq(Projects.userId, userId),
            eq(Projects.createdBy, userId),
            isNotNull(Deployments.cleanup),
          )
        : undefined;
    const [deployment] = await tx
      .select({ id: Deployments.id })
      .from(Deployments)
      .innerJoin(Apps, eq(Apps.id, Deployments.appId))
      .innerJoin(Projects, eq(Projects.id, Apps.projectId))
      .where(
        and(
          eq(Deployments.id, deploymentId),
          eq(Deployments.controlFenced, false),
          purpose === "status"
            ? and(
                eq(Deployments.generation, Apps.desiredGeneration),
                eq(Deployments.executionComplete, false),
              )
            : undefined,
          or(activeDeploymentScope(userId), recorded),
        ),
      )
      // A log write can also pin retention or record truncation. Acquire
      // the write lock first to avoid two concurrent lock upgrades.
      .for(purpose === "publication" ? "share" : "update");
    if (!deployment) throw new Error("Deployment not found");
    return write(tx);
  });
}

// Resolve the project from the app and keep both rows stable through the write.
export async function lockOwnedApp(
  tx: Transaction,
  appId: number,
  userId: string,
  purpose: "active" | "retirement",
) {
  const [app] = await tx
    .select({
      id: Apps.id,
      projectId: Apps.projectId,
      repoId: Apps.repoId,
      resourceStatus: Apps.resourceStatus,
      retirement: Apps.retirement,
    })
    .from(Apps)
    .innerJoin(Projects, eq(Projects.id, Apps.projectId))
    .where(
      and(
        eq(Apps.id, appId),
        eq(Apps.createdBy, userId),
        purpose === "active" ? eq(Apps.resourceStatus, "active") : undefined,
        eq(Projects.userId, userId),
        purpose === "active"
          ? eq(Projects.resourceStatus, "active")
          : undefined,
      ),
    )
    .for("update");
  return app;
}

/** An app is usable only by its owner while both it and its project are active. */
export const activeAppEligibility = (userId: string) => ({
  createdBy: userId,
  resourceStatus: "active" as const,
  project: { userId, resourceStatus: "active" as const },
});

/** An eligible app alone does not authorize every linked deployment. */
export const activeDeploymentEligibility = (userId: string) => ({
  createdBy: userId,
  userId,
  resourceStatus: "active" as const,
});

export const activeDomains = (userId: string) => ({
  where: { userId, createdBy: userId, resourceStatus: "active" as const },
});

export const appSettings = (userId: string) => ({
  appDomains: activeDomains(userId),
  frameworkConfig: {
    where: { createdBy: userId, resourceStatus: "active" as const },
  },
});
