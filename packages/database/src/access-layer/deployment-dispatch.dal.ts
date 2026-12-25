import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { database } from "..";
import { Apps, DeploymentDispatches, Deployments, Projects } from "../schema";
import { activeDeploymentScope, lockOwnedApp } from "./app-eligibility";
import { InstallationChanged, lockUserInstallation } from "./github.dal";
import * as Effect from "effect/Effect";
import { legacyFailure, withAppLifecycle, writeFailure } from "./lifecycle";

export type Submission = {
  userId: string;
  submissionId: string;
  requestHash: string;
};
export type AdmissionTransaction = Parameters<
  Parameters<typeof database.transaction>[0]
>[0];
type Reader = Pick<typeof database, "select">;

export class SubmissionConflict extends Error {
  constructor() {
    super("Submission identity was already used for a different request.");
  }
}

export class AdmissionDenied extends Error {
  constructor() {
    super("App not found");
  }
}

export async function getDeploymentSubmission(
  userId: string,
  submissionId: string,
  reader: Reader = database,
) {
  const [result] = await reader
    .select({
      dispatch: DeploymentDispatches,
      deployment: Deployments,
      app: Apps,
      project: Projects,
    })
    .from(DeploymentDispatches)
    .innerJoin(
      Deployments,
      eq(Deployments.id, DeploymentDispatches.deploymentId),
    )
    .innerJoin(Apps, eq(Apps.id, Deployments.appId))
    .innerJoin(Projects, eq(Projects.id, Apps.projectId))
    .where(
      and(
        eq(DeploymentDispatches.userId, userId),
        eq(DeploymentDispatches.submissionId, submissionId),
        activeDeploymentScope(userId),
      ),
    );
  return result;
}

export async function getAppDispatches(appId: number, userId: string) {
  return database
    .select({
      deploymentId: DeploymentDispatches.deploymentId,
      submissionId: DeploymentDispatches.submissionId,
      generation: Deployments.generation,
      desiredGeneration: Apps.desiredGeneration,
      status: Deployments.status,
      state: DeploymentDispatches.state,
      attempts: DeploymentDispatches.attempts,
      nextAttemptAt: DeploymentDispatches.nextAttemptAt,
      leaseUntil: DeploymentDispatches.leaseUntil,
    })
    .from(DeploymentDispatches)
    .innerJoin(
      Deployments,
      eq(Deployments.id, DeploymentDispatches.deploymentId),
    )
    .innerJoin(Apps, eq(Apps.id, Deployments.appId))
    .innerJoin(Projects, eq(Projects.id, Apps.projectId))
    .where(
      and(
        eq(DeploymentDispatches.userId, userId),
        eq(Deployments.appId, appId),
        activeDeploymentScope(userId),
      ),
    )
    .orderBy(sql`${DeploymentDispatches.deploymentId} DESC`)
    .limit(100);
}

export async function lockDeploymentSubmission(
  tx: AdmissionTransaction,
  submission: Submission,
) {
  // Serializes duplicate admissions only; no network operation runs in this tx.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([submission.userId, submission.submissionId])}, 0))`,
  );
  const existing = await getDeploymentSubmission(
    submission.userId,
    submission.submissionId,
    tx,
  );
  if (existing && existing.dispatch.requestHash !== submission.requestHash)
    throw new SubmissionConflict();
  if (!existing) {
    // An inaccessible deployment still reserves the original submission ID.
    const [reserved] = await tx
      .select({ id: DeploymentDispatches.deploymentId })
      .from(DeploymentDispatches)
      .where(
        and(
          eq(DeploymentDispatches.userId, submission.userId),
          eq(DeploymentDispatches.submissionId, submission.submissionId),
        ),
      );
    if (reserved) throw new AdmissionDenied();
  }
  return existing;
}

export async function recordDeploymentDispatch(
  tx: AdmissionTransaction,
  submission: Submission,
  deploymentId: number,
) {
  await tx.insert(DeploymentDispatches).values({ ...submission, deploymentId });
}

export function admitDeployment(
  ...args: Parameters<typeof admitDeploymentEffect>
) {
  return Effect.runPromise(
    admitDeploymentEffect(...args).pipe(Effect.mapError(legacyFailure)),
  );
}

export function admitDeploymentEffect(
  params: typeof Deployments.$inferInsert,
  submission: Submission,
  installationId?: number,
) {
  // Wait outside the pool and transaction. Execution may still be retiring
  // the previous runtime, and needs its own database writes to finish.
  return withAppLifecycle(
    params.appId,
    Effect.tryPromise({
      try: () =>
        database.transaction(async (tx) => {
          if (
            params.userId !== submission.userId ||
            params.createdBy !== submission.userId
          ) {
            throw new AdmissionDenied();
          }
          const existing = await lockDeploymentSubmission(tx, submission);
          const app = await lockOwnedApp(
            tx,
            params.appId,
            submission.userId,
            "active",
          );
          if (
            !app ||
            app.repoId !== params.repoId ||
            (existing && existing.app.id !== app.id)
          ) {
            throw new AdmissionDenied();
          }
          if (existing) return existing.deployment;
          if (installationId !== undefined) {
            await lockUserInstallation(tx, submission.userId, installationId);
          }
          const [target] = await tx
            .update(Apps)
            .set({ desiredGeneration: sql`${Apps.desiredGeneration} + 1` })
            .where(eq(Apps.id, app.id))
            .returning({ generation: Apps.desiredGeneration });
          if (!target) throw new AdmissionDenied();

          const [deployment] = await tx
            .insert(Deployments)
            .values({ ...params, generation: target.generation })
            .returning();
          if (!deployment) throw new Error("Deployment creation failed");
          await recordDeploymentDispatch(tx, submission, deployment.id);
          return deployment;
        }),
      catch: (cause) =>
        cause instanceof AdmissionDenied ||
        cause instanceof SubmissionConflict ||
        cause instanceof InstallationChanged
          ? cause
          : writeFailure(cause),
    }).pipe(Effect.uninterruptible),
  );
}

export async function claimPendingDispatches(deploymentId?: number) {
  // One short statement commits the lease before the HTTP handoff. Expiry
  // recovers a dispatcher killed between the handoff and confirmation.
  const candidates = database
    .select({ deploymentId: DeploymentDispatches.deploymentId })
    .from(DeploymentDispatches)
    .innerJoin(
      Deployments,
      eq(Deployments.id, DeploymentDispatches.deploymentId),
    )
    .innerJoin(Apps, eq(Apps.id, Deployments.appId))
    .innerJoin(Projects, eq(Projects.id, Apps.projectId))
    .where(
      and(
        eq(DeploymentDispatches.userId, Deployments.userId),
        activeDeploymentScope(Deployments.userId),
        eq(Deployments.generation, Apps.desiredGeneration),
        eq(DeploymentDispatches.state, "pending"),
        lte(DeploymentDispatches.nextAttemptAt, sql`now()`),
        or(
          isNull(DeploymentDispatches.leaseUntil),
          lte(DeploymentDispatches.leaseUntil, sql`now()`),
        ),
        deploymentId === undefined
          ? undefined
          : eq(DeploymentDispatches.deploymentId, deploymentId),
      ),
    )
    .orderBy(DeploymentDispatches.nextAttemptAt)
    .limit(10)
    .for("update", { skipLocked: true });
  return database
    .update(DeploymentDispatches)
    .set({
      lease: randomUUID(),
      leaseUntil: sql`now() + interval '30 seconds'`,
      attempts: sql`${DeploymentDispatches.attempts} + 1`,
      updatedAt: sql`now()`,
    })
    .where(inArray(DeploymentDispatches.deploymentId, candidates))
    .returning();
}

export async function finishDispatch(
  dispatch: typeof DeploymentDispatches.$inferSelect,
  state: "pending" | "dispatched" | "rejected",
) {
  if (!dispatch.lease) return;
  // Ownership may have changed while the host was acknowledging delivery.
  const current = database
    .select({ id: Deployments.id })
    .from(Deployments)
    .innerJoin(Apps, eq(Apps.id, Deployments.appId))
    .innerJoin(Projects, eq(Projects.id, Apps.projectId))
    .where(
      and(
        eq(Deployments.id, dispatch.deploymentId),
        eq(Deployments.generation, Apps.desiredGeneration),
        activeDeploymentScope(dispatch.userId),
      ),
    )
    .for("share");
  await database
    .update(DeploymentDispatches)
    .set({
      state,
      lease: null,
      leaseUntil: null,
      nextAttemptAt: sql`now() + interval '5 seconds'`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        inArray(DeploymentDispatches.deploymentId, current),
        eq(DeploymentDispatches.userId, dispatch.userId),
        eq(DeploymentDispatches.lease, dispatch.lease),
      ),
    );
}
