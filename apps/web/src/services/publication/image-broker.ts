import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import {
  buildGrant,
  decodeExecution,
  isTaskWorkload,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { database } from "@repo/database";
import { and, eq, isNull, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
  WorkloadNodes as nodes,
} from "@repo/database/schema";
import { executionCommand } from "../bounded-executions";
import { matchesAssignment } from "../execution-identity";
import { lockProject, ProjectUnavailable } from "../project-definitions";
import { releasesEnabled, validateRelease } from "../source-releases";
import {
  activeTaskAttempt,
  requirePublishedBuild,
  tasksEnabled,
} from "../task-attempt";
import { readPin } from "../task-release-pins";
import { verifiedPublication } from "./evidence";
import { imagePartition, pullManifest, registryClient } from "./registry";

async function authorize(command: ExecutionCommand, peerPublicKey: string) {
  const {
    ownerId,
    projectId,
    environmentId,
    serviceId,
    requestId,
    release,
    workload,
  } = command;
  if (
    !releasesEnabled ||
    command.action !== "start" ||
    command.sequence !== 1 ||
    !release?.image
  )
    throw new ProjectUnavailable();
  const image = release.image;
  return database.transaction(async (tx) => {
    const project = await lockProject(tx, ownerId, projectId);
    if (project.environmentId !== environmentId) throw new ProjectUnavailable();
    const [service] = await tx
      .select()
      .from(ProjectServices)
      .where(
        and(
          eq(ProjectServices.id, serviceId),
          eq(ProjectServices.projectId, projectId),
          eq(ProjectServices.createdBy, ownerId),
          isNull(ProjectServices.retirement),
        ),
      )
      .for("share");
    const [claim] = await tx
      .select({ row: starts, node: nodes })
      .from(starts)
      .innerJoin(nodes, eq(nodes.id, starts.nodeId))
      .where(
        and(
          eq(starts.ownerId, ownerId),
          eq(starts.requestId, requestId),
          eq(starts.state, "recovery"),
          isNull(nodes.revokedAt),
          isNull(nodes.drainingAt),
          sql`clock_timestamp() < to_timestamp(${Math.min(command.expiresAt, command.leaseExpiresAt)}::double precision/1000)`,
        ),
      )
      .for("share");
    const run = claim?.row.execution;
    if (
      !service ||
      !claim?.node.enrolledAt ||
      claim.node.publicKey !== peerPublicKey ||
      !run?.pending ||
      run.issuedNodeId !== claim.node.id ||
      !matchesAssignment(claim.row, run) ||
      claim.row.nodeRevision === null ||
      claim.node.revision < claim.row.nodeRevision ||
      run.stopRequested ||
      run.state !== "unknown" ||
      !isDeepStrictEqual(
        command,
        executionCommand(claim.row, run, claim.node, "start"),
      )
    )
      throw new ProjectUnavailable();
    if (isTaskWorkload(workload)) {
      if (
        !tasksEnabled ||
        service.kind !== "job" ||
        run.taskGrant !== buildGrant(command) ||
        run.taskOutcome
      )
        throw new ProjectUnavailable();
      const attempt = await activeTaskAttempt(tx, ownerId, requestId);
      if (
        !attempt ||
        Boolean(attempt.hookNumber) !== (workload === "customer-hook-attempt")
      )
        throw new ProjectUnavailable();
      const target = {
        ownerId,
        projectId,
        environmentId,
        serviceId,
        runId: attempt.runId,
      };
      const pin = await readPin(tx, target);
      if (!pin || pin.releaseId !== release.id || pin.image !== image)
        throw new ProjectUnavailable();
      await requirePublishedBuild(tx, target, pin);
    } else {
      if (
        (workload !== "frontend" && workload !== "backend") ||
        service.kind !== workload
      )
        throw new ProjectUnavailable();
      await validateRelease(tx, claim.row, service);
    }
    const [origin] = await tx
      .select({ build: starts, node: nodes })
      .from(starts)
      .innerJoin(nodes, eq(starts.nodeId, nodes.id))
      .where(
        and(
          eq(starts.ownerId, ownerId),
          eq(starts.serviceId, serviceId),
          eq(starts.projectId, projectId),
          eq(starts.environmentId, environmentId),
          eq(starts.requestId, release.id),
          eq(starts.workload, "build"),
        ),
      )
      .for("share");
    if (
      !origin ||
      origin.build.release?.imageCleanup ||
      !verifiedPublication(origin.build, origin.node) ||
      origin.build.execution?.publication?.image !== image
    )
      throw new ProjectUnavailable();
    return { image, limit: origin.build.execution.publication.bytes };
  });
}

// Only the private bridge supplies the authenticated peer key. Never take
// it from the request body. A copied start command conveys no authority to
// another listener. Neither node nor guest receives the registry bearer.
export function imageBroker(adapters: {
  pullBearer: (repository: string, signal: AbortSignal) => Promise<string>;
  request?: typeof fetch;
}) {
  return Effect.fn("executionImage")(
    function* (input: ExecutionCommand, peerPublicKey: string) {
      const clock = yield* Clock.Clock;
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const command = decodeExecution(input);
          const { image, limit } = await authorize(command, peerPublicKey);
          const partition = imagePartition(command);
          const remaining =
            Math.min(command.expiresAt, command.leaseExpiresAt) -
            clock.currentTimeMillisUnsafe();
          if (remaining <= 0) throw new ProjectUnavailable();
          const deadline = AbortSignal.any([
            signal,
            AbortSignal.timeout(remaining),
          ]);
          const bearer = await adapters.pullBearer(
            "nmt-solutions/service-" + partition,
            deadline,
          );
          const content = await pullManifest(
            registryClient(bearer, deadline, adapters.request, {
              partition,
              role: "reader",
            }),
            partition,
            image,
            limit,
          );
          await authorize(command, peerPublicKey);
          deadline.throwIfAborted();
          return content;
        },
        catch: () => new ProjectUnavailable(),
      });
    },
    Effect.orElseSucceed(() => null),
  );
}
