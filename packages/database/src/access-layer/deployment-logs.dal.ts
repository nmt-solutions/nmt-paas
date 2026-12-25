import { eq, sql, type InferInsertModel } from "drizzle-orm";
import { database } from "..";

import { DeploymentLogs, Deployments } from "../tables/deployment";
import { UserAccounts } from "../tables/account";
import catalog from "../../../../docs/config/platform-defaults.v1.json";
import { effectivePlan } from "./effective-plan";
import { retainedObjectBytes } from "./object-storage";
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
    columns: { id: true, logNotice: true },
    extras: {
      expired: (deployment) =>
        sql<boolean>`${deployment.logExpiresAt} <= statement_timestamp()`,
    },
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
  const rows = deployment.expired ? [] : deployment.deploymentLogs;
  const notice = deployment.expired
    ? ("expired" as const)
    : deployment.logNotice;
  const logs = rows.slice(0, input.limit);
  if (input.after === undefined) logs.reverse();
  return {
    ...(notice && { notice }),
    logs,
    hasMore: rows.length > input.limit,
    oldestCursor: logs[0]?.id ?? null,
    newestCursor: logs.at(-1)?.id ?? null,
  };
};

export function collectExpiredDeploymentLogs() {
  return database.execute(sql`
    DELETE FROM "DeploymentLogs" WHERE id IN (
      SELECT l.id FROM "DeploymentLogs" l
      JOIN "Deployments" d ON d.id=l."deploymentId"
      WHERE d."logExpiresAt" <= statement_timestamp()
      ORDER BY d."logExpiresAt",l.id LIMIT 500 FOR UPDATE OF l SKIP LOCKED
    )
  `);
}

// Buffer.write stops before a partial UTF-8 sequence. Keep the remaining
// byte(s) available for the next message without adding a replacement glyph.
function prefix(message: string, bytes: number) {
  if (bytes <= 0) return "";
  if (Buffer.byteLength(message) <= bytes) return message;
  const buffer = Buffer.alloc(bytes);
  const written = buffer.write(message);
  return buffer.toString("utf8", 0, written);
}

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
    async (tx) => {
      const ownerId = params.ownerId ?? params.createdBy;
      await tx
        .insert(UserAccounts)
        .values({ ownerId, plan: "Free" })
        .onConflictDoNothing();
      const [account] = await tx
        .select({ plan: effectivePlan })
        .from(UserAccounts)
        .where(eq(UserAccounts.ownerId, ownerId))
        .for("update");
      if (!account) throw new Error("Owner unavailable");
      const plans = {
        Free: catalog.plans.free,
        Starter: catalog.plans.starter,
        Pro: catalog.plans.pro,
      };
      const terms = plans[account.plan as keyof typeof plans];
      const target = eq(Deployments.id, params.deploymentId);
      const [deployment] = await tx
        .select({
          days: Deployments.logRetentionDays,
          expired: sql<boolean>`${Deployments.logExpiresAt} <= statement_timestamp()`,
        })
        .from(Deployments)
        .where(target);
      if (!deployment || deployment.expired) return;
      const [usage] = await tx
        .select({
          total:
            sql<number>`coalesce(sum(octet_length(${DeploymentLogs.message})),0)`.mapWith(
              Number,
            ),
          recent:
            sql<number>`coalesce(sum(octet_length(${DeploymentLogs.message})) filter (
          where ${DeploymentLogs.createdAt} > statement_timestamp() - interval '1 second'),0)`.mapWith(
              Number,
            ),
        })
        .from(DeploymentLogs)
        .where(eq(DeploymentLogs.deploymentId, params.deploymentId));
      if (!usage) throw new Error("Log usage unavailable");
      const used = await retainedObjectBytes(tx, ownerId);
      const storage = terms.maxArtifactAndTaskObjectBytes - Number(used);
      const execution = terms.maxLogBytesPerExecution - usage.total;
      const rate = terms.maxLogBytesPerSecondPerExecution - usage.recent;
      const remaining = Math.min(storage, execution, rate);
      const message = prefix(params.message, remaining);
      if (!deployment.days || message !== params.message) {
        const notice =
          remaining === storage
            ? "storage"
            : remaining === execution
              ? "execution"
              : "rate";
        await tx
          .update(Deployments)
          .set({
            logRetentionDays: deployment.days ?? terms.logRetentionDays,
            logNotice: message !== params.message ? notice : undefined,
            modifiedAt: sql`"modifiedAt"`,
          })
          .where(target);
      }
      if (!message) return;
      await tx.insert(DeploymentLogs).values({
        deploymentId: params.deploymentId,
        message,
        createdAt: sql`clock_timestamp()`,
        createdBy: params.createdBy,
      });
    },
  );
