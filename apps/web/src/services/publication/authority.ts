import "server-only";
import { isDeepStrictEqual } from "node:util";
import {
  buildGrant,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import settings from "../../config/releases.json";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  UserAccounts,
  ResourceStarts as starts,
  WorkloadNodes,
  type SourceRelease,
} from "@repo/database/schema";
import { checkTaskStorage } from "../task-submission";
import { effectivePlan, lockAccountPlan } from "../account";
import { lockProject } from "../project-definitions";
import { matchesAssignment, releasePayload } from "../execution-identity";
import { validateRelease } from "../source-releases";
import { buildInputs } from "../scoped-secrets";
import { coversIssuedPlan } from "../plan-terms";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
export type Provenance = NonNullable<SourceRelease["provenance"]>;
export type Target = Pick<
  ExecutionCommand,
  "ownerId" | "projectId" | "environmentId" | "serviceId" | "requestId"
>;
const denied = () => new Error("Release unavailable");

export async function currentBuild(
  tx: Tx,
  target: Target,
  command?: ExecutionCommand,
) {
  const project = await lockProject(tx, target.ownerId, target.projectId);
  if (project.environmentId !== target.environmentId) throw denied();
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, target.serviceId),
        eq(ProjectServices.projectId, project.id),
        eq(ProjectServices.createdBy, target.ownerId),
        isNull(ProjectServices.retirement),
      ),
    )
    .for("share");
  const key = and(
    eq(starts.ownerId, target.ownerId),
    eq(starts.requestId, target.requestId),
    eq(starts.projectId, project.id),
    eq(starts.serviceId, target.serviceId),
    eq(starts.environmentId, project.environmentId),
    eq(starts.workload, "build"),
  );
  const [row] = await tx.select().from(starts).where(key).for("update");
  const release = row?.release;
  const proof = release?.provenance;
  if (
    !service?.source ||
    !row ||
    !release ||
    !proof ||
    !row.nodeId ||
    !row.allocation ||
    !release.buildInputs
  )
    throw denied();
  await validateRelease(tx, row, service);
  const [node] = await tx
    .select()
    .from(WorkloadNodes)
    .where(
      and(
        eq(WorkloadNodes.id, row.nodeId),
        isNull(WorkloadNodes.revokedAt),
        isNull(WorkloadNodes.drainingAt),
      ),
    )
    .for("share");
  if (
    !node?.enrolledAt ||
    row.nodeRevision === null ||
    node.revision < row.nodeRevision ||
    node.publicKey === settings.publisherPublicKey ||
    node.publicKey === settings.sourcePublicKey
  )
    throw denied();
  const run = row.execution;
  if (command) {
    if (
      row.state !== "recovery" ||
      !run ||
      run.issuedNodeId !== node.id ||
      !matchesAssignment(row, run) ||
      run.buildGrant !== buildGrant(command) ||
      run.stopRequested ||
      run.executionId !== command.executionId ||
      run.generation !== command.generation ||
      run.volumeId !== command.volumeId ||
      command.workload !== "build" ||
      command.action !== "start" ||
      command.sequence !== 1 ||
      command.nodeId !== node.id ||
      command.hostId !== node.hostId ||
      command.bundleDigest !== node.bundleDigest ||
      command.operatorId !== node.ownerId ||
      command.expiresAt !== run.expiresAt ||
      command.issuedAt !== run.issuedAt ||
      !isDeepStrictEqual(command.release, releasePayload(release))
    )
      throw denied();
  } else if (row.state !== "reserved" || run) throw denied();
  const deadline = run
    ? Math.min(run.expiresAt, run.leaseExpiresAt)
    : row.deadline.getTime();
  const [timing] = await tx
    .select({
      valid: sql<boolean>`clock_timestamp() < to_timestamp(${deadline}::double precision/1000)`,
    })
    .from(starts)
    .where(key);
  if (!timing?.valid) throw denied();

  return {
    service,
    plan: row.plan,
    source: service.source,
    release,
    proof,
    run,
    async inputs() {
      // A job report carries plan-specific time, size and serialization
      // limits. Recheck that plan at handoff, publication and receipt.
      if (service.kind === "job") {
        const [account] = await tx
          .select({ plan: effectivePlan })
          .from(UserAccounts)
          .where(eq(UserAccounts.ownerId, target.ownerId))
          .for("share");
        if (!account || !coversIssuedPlan(account.plan, row.plan))
          throw denied();
      }
      const actual = await buildInputs(tx, target);
      if (!isDeepStrictEqual(actual, release.buildInputs)) throw denied();
      return actual;
    },
    async reserveImage(image: string, bytes: number) {
      // This is the same project lock used by cleanup. Commit the digest
      // before any registry I/O, including a possible lost manifest reply.
      const { terms } = await lockAccountPlan(tx, target.ownerId);
      const [fenced] = await tx
        .select({ id: starts.requestId })
        .from(starts)
        .where(
          and(
            eq(starts.serviceId, target.serviceId),
            eq(starts.workload, "build"),
            sql`${starts.release} #>> '{provenance,receipt,image}'=${image}`,
            sql`${starts.release} #>> '{imageCleanup,state}' <> 'removed'`,
          ),
        )
        .limit(1);
      if (fenced) throw denied();
      await tx
        .update(starts)
        .set({
          release: {
            ...release,
            provenance: {
              ...proof,
              outcome: "publishing",
              upload: { image, bytes },
            },
          },
        })
        .where(key);
      await checkTaskStorage(
        tx,
        target.ownerId,
        0,
        terms.maxArtifactAndTaskObjectBytes,
      );
    },
    async save(
      outcome: Provenance["outcome"],
      extra?: Pick<
        Provenance,
        "archive" | "receipt" | "registration" | "taskProblem"
      >,
    ) {
      await tx
        .update(starts)
        .set({
          release: { ...release, provenance: { ...proof, ...extra, outcome } },
        })
        .where(key);
    },
  };
}

export async function claimBuild(
  tx: Tx,
  scope: ExecutionCommand,
  initial: boolean,
) {
  const build = await currentBuild(tx, scope, scope);
  if (
    !build.run?.pending ||
    build.run.sequence !== 1 ||
    build.run.operationId !== scope.operationId ||
    build.proof.outcome !== (initial ? "staged" : "building")
  )
    throw denied();
  if (initial) await build.save("building");
  return build.inputs();
}
