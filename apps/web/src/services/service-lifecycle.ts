import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
  ServiceOperations as operations,
  type SourceRelease,
} from "@repo/database/schema";
import { ProjectId } from "./project-definitions";

const uuid = Schema.String.check(Schema.isUUID());
export class ResizeUnavailable extends Schema.TaggedError<ResizeUnavailable>()(
  "ResizeUnavailable",
  { reason: Schema.Literals(["host", "account", "allowance", "storage"]) },
) {}

const serviceTarget = {
  projectId: ProjectId,
  serviceId: uuid,
  requestId: uuid,
  releaseId: uuid,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  operationId: uuid,
};

export const ServiceCommand = Schema.Union([
  Schema.Struct({
    ...serviceTarget,
    action: Schema.Literals(["stop", "restart"]),
  }),
  Schema.Struct({
    ...serviceTarget,
    action: Schema.Literal("start"),
    startSize: Schema.optionalKey(
      Schema.Struct({
        catalogVersion: Schema.NonEmptyString,
        profileId: Schema.NonEmptyString,
      }),
    ),
  }),
  Schema.Struct({
    ...serviceTarget,
    action: Schema.Literal("resize"),
    catalogVersion: Schema.NonEmptyString,
    profileId: Schema.NonEmptyString,
  }),
]);

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Service = typeof ProjectServices.$inferSelect;
type Start = typeof starts.$inferSelect;
type ReleaseAccess = {
  installationId: number | null;
  inputs: NonNullable<SourceRelease["buildInputs"]>;
};

export const buildSecretsChanged =
  "Build secrets changed. Build a new release.";

function resumeIssue(
  service: Service,
  release: SourceRelease,
  access: ReleaseAccess,
) {
  if (service.source?.repoId !== release.repoId) {
    return "The repository changed. Build a new release.";
  }
  if (access.installationId !== release.installationId) {
    return "GitHub access changed. Check the source before starting this version.";
  }
  if (!isDeepStrictEqual(access.inputs, release.buildInputs)) {
    return buildSecretsChanged;
  }
  return null;
}

// A newer failed build or a rolled-back candidate is never the version
// to resume. Only the last guest selected for production owns that data.
export async function serviceState(
  tx: Tx,
  service: Service,
  environmentId: string,
  apps: {
    item: Start;
    expiredCheck: boolean;
    unavailable: boolean;
    pending: boolean;
  }[],
  access?: ReleaseAccess,
) {
  if (service.kind !== "frontend" && service.kind !== "backend") {
    return null;
  }

  const [guest] = await tx
    .select()
    .from(starts)
    .where(
      and(
        eq(starts.ownerId, service.createdBy),
        eq(starts.projectId, service.projectId),
        eq(starts.environmentId, environmentId),
        eq(starts.serviceId, service.id),
        eq(starts.workload, service.kind),
        sql`${starts.execution}->>'production'='serving'`,
      ),
    )
    .orderBy(desc(sql`(${starts.execution}->>'generation')::bigint`))
    .limit(1);
  const run = guest?.execution;
  if (!guest || !run || !guest.release?.image) {
    return null;
  }

  const [latest] = await tx
    .select({
      command: operations,
      resumedFrom: sql<
        string | null
      >`${starts.release}->'resume'->>'requestId'`,
      execution: starts.execution,
    })
    .from(operations)
    .innerJoin(
      starts,
      and(
        eq(starts.ownerId, operations.ownerId),
        eq(starts.requestId, operations.targetRequestId),
        eq(starts.serviceId, operations.serviceId),
      ),
    )
    .where(
      and(
        eq(operations.ownerId, service.createdBy),
        eq(operations.serviceId, service.id),
      ),
    )
    .orderBy(desc(operations.version))
    .limit(1);
  const current =
    apps.find((row) => row.item.requestId === guest.requestId) ??
    apps.find((row) => row.item.release?.image);

  // A stop while resuming targets the pending request, never the earlier
  // guest. Preserve its evidence even if it never became ready to serve.
  const resuming = current?.item.release?.resume?.requestId === guest.requestId;
  const target = current && resuming ? current.item : guest;
  const cancelled =
    latest?.resumedFrom === guest.requestId && latest.command.action === "stop";
  const operation =
    latest &&
    (latest.command.targetRequestId === guest.requestId ||
      latest.command.operationId === guest.release.resume?.operationId ||
      cancelled)
      ? latest.command
      : null;
  const lastStop = cancelled && latest.execution ? latest.execution : run;
  const observedGuest = current ? current.item.execution : lastStop;
  const stopped =
    !current &&
    guest.state === "released" &&
    !!lastStop.cleanupReceipt &&
    !!lastStop.confirmedAt;
  const running =
    !!current &&
    !current.expiredCheck &&
    !current.unavailable &&
    observedGuest?.production === "serving" &&
    !observedGuest.stopRequested &&
    observedGuest.state === "running" &&
    observedGuest.stage === "ready";
  let observed = "unknown";
  if (stopped) {
    observed = "stopped";
  } else if (running) {
    observed = "running";
  } else if (current?.pending && observedGuest?.stopRequested) {
    observed = "stopping";
  } else if (
    current &&
    (!current.item.execution ||
      current.pending ||
      (!current.expiredCheck && observedGuest?.state === "running")) &&
    !current.unavailable
  ) {
    observed = "starting";
  }

  const single =
    current?.item.requestId === target.requestId &&
    apps.length === 1 &&
    !current.unavailable;

  const hardware = service.hardware ?? guest.hardware;
  const canStart =
    stopped &&
    apps.length === 0 &&
    lastStop.retainedVolumeId === run.volumeId &&
    hardware.storageBytes === guest.hardware.storageBytes;
  // A stopped app can have a new saved CPU and memory profile. Bind Start
  // to that selection so an older dialog cannot accept a different rate.
  const changedSize = canStart && !isDeepStrictEqual(hardware, guest.hardware);
  const canRestart = single && running;
  const pendingResize =
    operation?.action === "resize" &&
    operation.targetRequestId === guest.requestId &&
    !!current;
  const cancelResize =
    pendingResize &&
    single &&
    target.requestId === guest.requestId &&
    !!observedGuest?.stopRequested;
  // Automatic pushes only read desired state. Offering or authorizing
  // a new guest also requires the original release's current access.
  const issue =
    access && (canStart || canRestart)
      ? resumeIssue(service, guest.release, access)
      : null;

  return {
    target: {
      requestId: target.requestId,
      releaseId: guest.release.id,
      generation: target.execution?.generation ?? run.generation,
      version: latest?.command.version ?? 0,
      ...(changedSize && {
        startSize: {
          profileId: hardware.profileId,
          catalogVersion: hardware.catalogVersion,
        },
      }),
    },
    operationId: operation?.operationId,
    action: operation?.action,
    hardware,
    pendingSize: pendingResize ? operation.resizeHardware : null,
    cancelResize,
    resizeFailed:
      stopped &&
      operation?.action === "resize" &&
      operation.targetRequestId === guest.requestId,
    retryStop: !!observedGuest?.stopRequested && !!current,
    desired:
      operation?.action === "stop" &&
      (!current || current.item.requestId === operation.targetRequestId)
        ? "stopped"
        : "running",
    observed,
    volumeId:
      observedGuest?.volumeId ?? current?.item.release?.resume?.volumeId,
    executionId: observedGuest?.executionId,
    confirmedAt: lastStop.confirmedAt,
    resumeIssue: issue,
    canStart: canStart && !!access && !issue,
    canStop:
      cancelResize ||
      (single && !observedGuest?.stopRequested) ||
      (stopped && !!lastStop.quotaStop && operation?.action !== "stop"),
    canRestart: canRestart && !!access && !issue,
  };
}
