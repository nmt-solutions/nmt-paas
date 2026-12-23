import "server-only";
import type { database } from "@repo/database";
import { and, desc, eq, ne, sql } from "@repo/database/drizzle-orm";
import { PostgresBackups as backups } from "@repo/database/schema";
import type { DatabaseScope } from "./postgres";
import { backupPolicy } from "./postgres-backup-policy";
import { SecretError } from "./secret-custody";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
export type Backup = typeof backups.$inferSelect;
export type Source = DatabaseScope & { volumeId: string };

export function sourceOf(target: DatabaseScope, volumeId: string): Source {
  const {
    ownerId,
    projectId,
    serviceId,
    environmentId,
    requestId,
    executionId,
  } = target;
  return {
    ownerId,
    projectId,
    serviceId,
    environmentId,
    requestId,
    executionId,
    volumeId,
  };
}

// Claims and reservations hold the account row lock. Count every byte,
// including retired services and uncertain uploads. List only this volume.
export async function inventory(tx: Tx, source: Source, plan: string) {
  const [usage] = await tx
    .select({
      bytes: sql<number>`coalesce(sum(${backups.bytes}),0)`.mapWith(Number),
      snapshots:
        sql<number>`count(*) filter (where ${backups.kind}='manual' and ${backups.state} not in ('failed','expired'))`.mapWith(
          Number,
        ),
      now: sql<number>`floor(extract(epoch from clock_timestamp())*1000)`.mapWith(
        Number,
      ),
    })
    .from(backups)
    .where(eq(backups.ownerId, source.ownerId));
  if (!usage) throw new SecretError({ status: 503 });
  const owned = and(
    eq(backups.ownerId, source.ownerId),
    eq(backups.projectId, source.projectId),
    eq(backups.environmentId, source.environmentId),
    eq(backups.serviceId, source.serviceId),
    eq(backups.volumeId, source.volumeId),
  );
  const items = await tx
    .select()
    .from(backups)
    .where(and(owned, ne(backups.state, "expired")))
    .orderBy(desc(backups.createdAt));
  const policy = backupPolicy(plan, usage.now, usage);
  return { items, policy, usage, owned };
}

export async function backupView(
  tx: Tx,
  source: Source,
  plan: string,
  ready: boolean,
) {
  const { items, policy, usage } = await inventory(tx, source, plan);
  const active = items.filter(
    (item) => item.state !== "failed" && item.state !== "removing",
  );
  const pending = active.some((item) =>
    ["writing", "queued", "checking"].includes(item.state),
  );
  // A successful replacement resolves earlier space errors. A failed
  // schedule stays visible even if a manual snapshot subsequently succeeds.
  const lastFailure =
    items[0]?.failure ??
    items.find((item) => item.kind === "scheduled" && item.state !== "removing")
      ?.failure;
  const incomplete = items.some(
    (item) =>
      item.state === "unavailable" ||
      item.state === "removing" ||
      (item.state === "failed" && item.bytes > 0),
  );
  let failure = lastFailure ?? null;
  if (!failure && incomplete) failure = "archive";
  if (usage.bytes >= policy.limit) failure = "space";
  return {
    bytes: usage.bytes,
    limit: policy.limit,
    slots: policy.slots,
    snapshots: usage.snapshots,
    intervalHours: policy.interval / 3_600_000,
    days: policy.days,
    canSnapshot: ready && policy.canSnapshot && !pending,
    canCheck: ready && !pending,
    failure,
    points: active.map(
      ({ id, kind, state, createdAt, verifiedAt, expiresAt, bytes }) => ({
        id,
        kind,
        state,
        createdAt,
        verifiedAt,
        expiresAt,
        bytes,
      }),
    ),
  };
}

export async function requestBackup(
  tx: Tx,
  source: Source,
  plan: string,
  input:
    | { action: "snapshot"; submissionId: string }
    | { action: "verify"; backupId: string },
) {
  const { items, policy, usage, owned } = await inventory(tx, source, plan);
  const conflict = () => new SecretError({ status: 409 });
  const busy = items.some((item) =>
    ["queued", "writing", "checking"].includes(item.state),
  );
  if (input.action === "verify") {
    const point = items.find((item) => item.id === input.backupId);
    if (!point) throw new SecretError({ status: 404 });
    if (busy || (point.state !== "verified" && point.state !== "unavailable"))
      throw conflict();
    await tx
      .update(backups)
      .set({ state: "checking" })
      .where(and(owned, eq(backups.id, point.id)));
    return { id: point.id };
  }
  const [prior] = await tx
    .select()
    .from(backups)
    .where(
      and(
        eq(backups.ownerId, source.ownerId),
        eq(backups.submissionId, input.submissionId),
      ),
    );
  if (prior) {
    if (
      prior.serviceId !== source.serviceId ||
      prior.volumeId !== source.volumeId ||
      prior.projectId !== source.projectId ||
      prior.environmentId !== source.environmentId ||
      prior.requestId !== source.requestId ||
      prior.executionId !== source.executionId
    )
      throw conflict();
    return { id: prior.id };
  }
  if (!policy.canSnapshot || busy) throw conflict();
  const [point] = await tx
    .insert(backups)
    .values({
      ...source,
      kind: "manual",
      state: "queued",
      createdAt: usage.now,
      expiresAt: policy.expiresAt,
      submissionId: input.submissionId,
    })
    .returning({ id: backups.id });
  if (!point) throw conflict();
  return point;
}
