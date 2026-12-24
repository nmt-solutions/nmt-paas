import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, desc, eq, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices,
  ResourceStarts as starts,
  WorkloadNodes,
  PostgresBackups,
  PostgresWal,
  PostgresHistory,
} from "@repo/database/schema";
import { lockAccountPlan } from "./account";
import { confirmedPostgresDetach } from "./bounded-executions";
import { PostgresAdmission } from "./postgres-admission";
import { checkingBackup } from "./postgres-restore";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectUnavailable,
} from "./project-definitions";
import { ServiceRetirement } from "./service-retirement";

type Target = typeof ServiceRetirement.Type;
type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Start = typeof starts.$inferSelect;

export const DeletePostgresData = Schema.Struct({
  ...ServiceRetirement.fields,
  volumeId: Schema.String.check(Schema.isUUID()),
  revision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  confirm: Schema.Literal("delete-disk-and-backups"),
});

export async function archiveInventory(tx: Tx, row: Start, writers: Start[]) {
  const volumeId = row.execution!.volumeId;
  const bases = await tx
    .select()
    .from(PostgresBackups)
    .where(eq(PostgresBackups.volumeId, volumeId))
    .orderBy(PostgresBackups.id);
  const wal = await tx
    .select()
    .from(PostgresWal)
    .where(eq(PostgresWal.volumeId, volumeId))
    .orderBy(PostgresWal.id);
  const [history] = await tx
    .select()
    .from(PostgresHistory)
    .where(eq(PostgresHistory.volumeId, volumeId));
  const owned = (item: Target & { ownerId: string }) =>
    item.ownerId === row.ownerId &&
    item.projectId === row.projectId &&
    item.serviceId === row.serviceId &&
    item.environmentId === row.environmentId;
  const archives = [
    ...bases.filter((item) => item.state !== "expired"),
    ...wal.map((item) => ({ ...item, kind: "wal" as const })),
  ];
  if (
    (history && !owned(history)) ||
    archives.some(
      (item) =>
        !owned(item) ||
        !writers.some(
          (writer) =>
            writer.requestId === item.requestId &&
            writer.execution?.executionId === item.executionId,
        ),
    )
  )
    throw new ProjectUnavailable();

  // A missing reply to an upload is not evidence that no PUT can still land.
  // Leave such namespaces and their charges for independent reconciliation.
  const blocked =
    history?.requested != null ||
    archives.some(
      (item) =>
        item.state !== "verified" &&
        item.state !== "unavailable" &&
        !(item.state === "failed" && item.bytes === 0),
    );
  const objects = archives.filter((item) => item.bytes > 0);
  const revision = createHash("sha256")
    .update(
      JSON.stringify([
        "postgres-retirement-v1",
        row.execution!.issuedIdentity,
        row.execution!.postgresGrant,
        row.execution!.cleanupReceipt,
        objects,
        history,
      ]),
    )
    .digest("hex");
  return { revision, blocked, objects };
}

export async function retainedDisks(tx: Tx, ownerId: string, target: Target) {
  const { projectId, environmentId, serviceId } = target;
  const project = await lockProject(tx, ownerId, projectId);
  if (project.environmentId !== environmentId) throw new ProjectUnavailable();
  await lockAccountPlan(tx, ownerId);
  const [service] = await tx
    .select()
    .from(ProjectServices)
    .where(
      and(
        eq(ProjectServices.id, serviceId),
        eq(ProjectServices.projectId, projectId),
        eq(ProjectServices.createdBy, ownerId),
        eq(ProjectServices.kind, "database"),
      ),
    )
    .for("update");
  if (
    !service ||
    (service.retirement && service.retirement.environmentId !== environmentId)
  )
    throw new ProjectUnavailable();

  const rows = await tx
    .select()
    .from(starts)
    .where(eq(starts.serviceId, serviceId))
    .orderBy(desc(sql`(${starts.execution}->>'generation')::bigint`));
  if (
    rows.some(
      (row) =>
        row.ownerId !== ownerId ||
        row.projectId !== projectId ||
        row.environmentId !== environmentId,
    )
  )
    throw new ProjectUnavailable();
  const settled =
    service.retirement?.pending.length === 0 &&
    rows.every(
      (row) =>
        !["queued", "waiting", "reserved", "recovery"].includes(row.state),
    );
  const disks = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const run = row.execution;
    if (!run || row.workload !== "database") continue;
    if (!run.postgres) throw new ProjectUnavailable();
    if (seen.has(run.volumeId)) continue;
    seen.add(run.volumeId);
    if (
      row.state !== "released" ||
      run.retainedVolumeId !== run.volumeId ||
      !row.nodeId
    )
      continue;

    const writers = rows.filter(
      (item) => item.execution?.volumeId === run.volumeId,
    );
    const archive = await archiveInventory(tx, row, writers);
    const [node] = await tx
      .select()
      .from(WorkloadNodes)
      .where(eq(WorkloadNodes.id, row.nodeId));
    const detached =
      node && writers.every((writer) => confirmedPostgresDetach(writer, node));
    const operation = run.postgresDeletion;
    const eligible =
      settled &&
      !checkingBackup(run) &&
      detached &&
      !archive.blocked &&
      (!operation || operation.remaining === archive.revision);
    disks.push({ row, run, archive, eligible, writers });
  }
  return disks;
}

function retentionTransaction<A>(operation: (tx: Tx) => Promise<A>) {
  return Effect.tryPromise({
    try: () => database.transaction(operation),
    catch: (cause) =>
      cause instanceof ProjectUnavailable ? cause : new DefinitionUnavailable(),
  });
}

export const postgresDisks = Effect.fn("postgresDisks")(function* (
  ownerId: string,
  target: Target,
) {
  const approval = yield* PostgresAdmission;
  const disks = yield* retentionTransaction((tx) =>
    retainedDisks(tx, ownerId, target),
  );
  return disks.map(({ run, row, archive, eligible }) => ({
    volumeId: run.volumeId,
    version: run.postgres!.version,
    storageBytes: row.hardware.storageBytes,
    state: run.postgresDeletion?.state ?? ("retained" as const),
    revision:
      approval && eligible && (!archive.objects.length || approval.backups)
        ? (run.postgresDeletion?.revision ?? archive.revision)
        : undefined,
    backups: archive.objects.flatMap((item) =>
      item.kind === "wal" ? [] : [{ id: item.id, kind: item.kind }],
    ),
    archiveBytes: archive.objects.reduce(
      (total, item) => total + item.bytes,
      0,
    ),
  }));
});

export const deletePostgresData = Effect.fn("deletePostgresData")(function* (
  ownerId: string,
  input: typeof DeletePostgresData.Type,
) {
  const approval = yield* PostgresAdmission;
  if (!approval || input.confirm !== "delete-disk-and-backups")
    return yield* new ProjectUnavailable();
  return yield* retentionTransaction(async (tx) => {
    const disks = await retainedDisks(tx, ownerId, input);
    const disk = disks.find((item) => item.run.volumeId === input.volumeId);
    if (!disk?.eligible || (disk.archive.objects.length && !approval.backups))
      throw new ProjectUnavailable();
    const { row, run, archive } = disk;
    const operation = run.postgresDeletion;
    if (input.revision !== (operation?.revision ?? archive.revision))
      throw new ProjectUnavailable();
    if (operation && operation.state !== "retry") return operation.state;
    await tx
      .update(starts)
      .set({
        execution: {
          ...run,
          postgresDeletion: {
            attempt: randomUUID(),
            revision: input.revision,
            remaining: archive.revision,
            state: "pending",
          },
        },
      })
      .where(
        and(eq(starts.ownerId, ownerId), eq(starts.requestId, row.requestId)),
      );
    return "pending" as const;
  });
});
