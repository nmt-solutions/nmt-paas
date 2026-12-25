import "server-only";
import type { database } from "@repo/database";
import { and, desc, eq, ne, sql } from "@repo/database/drizzle-orm";
import {
  PostgresBackups as backups,
  PostgresHistory as history,
  PostgresWal as wal,
  SecurityAudit,
} from "@repo/database/schema";
import settings from "../config/postgres-backups.json";
import type { DatabaseScope } from "./postgres";
import { backupPolicy } from "./postgres-backup-policy";
import { historyPolicy, recoverableHistory } from "./postgres-history-policy";
import { SecretError } from "./secret-custody";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
export type Backup = typeof backups.$inferSelect;
export type Source = DatabaseScope & { volumeId: string };

export function volumeScope(source: Source) {
  const { ownerId, projectId, environmentId, serviceId, volumeId } = source;
  return { ownerId, projectId, environmentId, serviceId, volumeId };
}

export async function historySettings(tx: Tx, source: Source, plan: string) {
  const owned = and(
    eq(history.ownerId, source.ownerId),
    eq(history.projectId, source.projectId),
    eq(history.environmentId, source.environmentId),
    eq(history.serviceId, source.serviceId),
    eq(history.volumeId, source.volumeId),
  );
  const [row] = await tx.select().from(history).where(owned);
  const policy = historyPolicy(plan, row?.days);
  return { owned, row, policy, version: row?.version ?? 0 };
}

export async function configureHistory(
  tx: Tx,
  source: Source,
  plan: string,
  input: { days: number; version: number },
) {
  const { owned, row, policy, version } = await historySettings(
    tx,
    source,
    plan,
  );
  if (input.days < 1 || input.days > policy.maxDays)
    throw new SecretError({ status: 400 });
  if (input.version !== version) throw new SecretError({ status: 409 });
  const change = { days: input.days, version: version + 1 };
  if (row) {
    await tx.update(history).set(change).where(owned);
  } else {
    await tx.insert(history).values({ ...volumeScope(source), ...change });
  }
  await tx.insert(SecurityAudit).values({
    principalId: source.ownerId,
    projectId: source.projectId,
    environmentId: source.environmentId,
    serviceId: source.serviceId,
    actor: "Owner",
    category: "policy",
    action: "Recovery window updated",
    revision: change.version,
  });
  return change;
}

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
// including retired services and uncertain uploads.
export async function backupUsage(tx: Tx, ownerId: string) {
  const [usage] = await tx
    .select({
      bytes: sql<number>`coalesce(sum(${backups.bytes}),0) +
        (select coalesce(sum(${wal.bytes}),0) from ${wal} where ${wal.ownerId}=${ownerId})`.mapWith(
        Number,
      ),
      snapshots:
        sql<number>`count(*) filter (where ${backups.kind}='manual' and ${backups.state} not in ('failed','expired'))`.mapWith(
          Number,
        ),
      now: sql<number>`floor(extract(epoch from clock_timestamp())*1000)`.mapWith(
        Number,
      ),
    })
    .from(backups)
    .where(eq(backups.ownerId, ownerId));
  if (!usage) throw new SecretError({ status: 503 });
  return usage;
}

export async function inventory(tx: Tx, source: Source, plan: string) {
  const usage = await backupUsage(tx, source.ownerId);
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
  return { items, policy, usage, owned, plan };
}

export const archiveInterval = settings.archiveIntervalSeconds * 1000;
export type Wal = typeof wal.$inferSelect;
export type Inventory = Awaited<ReturnType<typeof inventory>>;

export async function historyInventory(
  tx: Tx,
  source: Source,
  view: Inventory,
) {
  const config = await historySettings(tx, source, view.plan);
  const rows = await tx
    .select()
    .from(wal)
    .where(
      and(
        eq(wal.ownerId, source.ownerId),
        eq(wal.projectId, source.projectId),
        eq(wal.environmentId, source.environmentId),
        eq(wal.serviceId, source.serviceId),
        eq(wal.volumeId, source.volumeId),
      ),
    )
    .orderBy(sql`(${wal.batch}->>'first')::bigint`);
  const bases = view.items.flatMap((item) =>
    item.state === "verified" && item.anchor
      ? [{ ...item.anchor, id: item.id }]
      : [],
  );
  const verified = rows.filter((item) => item.state === "verified");
  const batches = rows
    .filter((item) => item.state === "verified" || item.state === "unavailable")
    .map((item) => ({
      ...item.batch,
      id: item.id,
      unavailable: item.state === "unavailable",
    }));
  const range = recoverableHistory(
    config.policy,
    view.usage.now,
    bases,
    batches,
  );
  const base = view.items.find((item) => item.id === range?.baseId);
  return {
    ...config,
    rows,
    bases,
    verified,
    range,
    base,
    executionId: source.executionId,
  };
}

export type History = Awaited<ReturnType<typeof historyInventory>>;

export function offered(view: Inventory, history: History) {
  const { range } = history;
  if (
    range &&
    history.row?.failure !== "key" &&
    history.row?.executionId === history.executionId &&
    view.items.some((point) => point.id === range.baseId && point.pinned)
  )
    return range;
}

export function recoveryChain(
  view: Inventory,
  config: History,
  instant: number,
) {
  const range = offered(view, config);
  if (!range || instant < range.from || instant > range.through) return;
  const base = config.bases.find((item) => item.id === range.baseId);
  if (!base) return;
  const required = new Set(range.walIds);
  const rows: Wal[] = [];
  for (const row of config.verified) {
    if (!required.has(row.id)) continue;
    rows.push(row);
    if (row.batch.through >= instant) return { base, rows };
  }
}

export async function checkTime(
  tx: Tx,
  source: Source,
  plan: string,
  instant: number,
) {
  const view = await inventory(tx, source, plan);
  const config = await historyInventory(tx, source, view);
  const range = offered(view, config);
  if (
    !range ||
    instant < range.from ||
    instant > range.through ||
    config.row?.requested
  )
    throw new SecretError({ status: 409 });
  await tx
    .update(history)
    .set({
      requested: instant,
      checked: null,
      checkedAt: null,
      executionId: source.executionId,
    })
    .where(config.owned);
  return { accepted: true };
}

async function historyView(
  tx: Tx,
  source: Source,
  view: Inventory,
  ready: boolean,
) {
  const config = await historyInventory(tx, source, view);
  const { policy, row, version } = config;
  const range = offered(view, config);
  const checked = row?.checked;
  const last = row?.lastArchive ?? config.bases[0]?.from;
  const late = ready && last && view.usage.now - last > archiveInterval * 2;
  const failure =
    row?.failure ?? (late || (config.range && !range) ? "archive" : null);
  const gap =
    failure === "gap" ||
    config.rows.some(
      (item) =>
        item.state === "unavailable" &&
        (!range || item.batch.through > range.through),
    );
  return {
    ...policy,
    version,
    editable: ready,
    failure,
    gap,
    range: range && {
      from: range.from,
      through: range.through,
      limited: range.limited,
    },
    pending: !!row?.requested,
    checked:
      checked && range && checked >= range.from && checked <= range.through
        ? checked
        : null,
    checkedAt: row?.checkedAt,
  };
}

export function backupInProgress(items: readonly Backup[]) {
  return items.some((item) =>
    ["queued", "writing", "checking"].includes(item.state),
  );
}

export async function backupView(
  tx: Tx,
  source: Source,
  plan: string,
  ready: boolean,
) {
  const view = await inventory(tx, source, plan);
  const { items, policy, usage } = view;
  const active = items.filter(
    (item) => item.state !== "failed" && item.state !== "removing",
  );
  const pending = backupInProgress(items);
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
  if (!policy.canCapture) failure = "space";
  return {
    history: await historyView(tx, source, view, ready),
    bytes: usage.bytes,
    limit: policy.limit,
    slots: policy.slots,
    snapshots: usage.snapshots,
    intervalHours: policy.interval / 3_600_000,
    days: policy.days,
    canCapture: policy.canCapture,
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

export async function backupSubmission(
  tx: Tx,
  ownerId: string,
  submissionId: string,
) {
  const [prior] = await tx
    .select()
    .from(backups)
    .where(
      and(eq(backups.ownerId, ownerId), eq(backups.submissionId, submissionId)),
    );
  return prior;
}

// Claim the owner-wide ID in the same transaction that pauses connections.
// An interrupted claim is handled by the broker's normal writing recovery.
export async function claimUpgradeBackup(
  tx: Tx,
  source: Source,
  submissionId: string,
  schedule: Pick<Backup, "createdAt" | "expiresAt">,
) {
  const [created] = await tx
    .insert(backups)
    .values({
      ...source,
      ...schedule,
      submissionId,
      kind: "scheduled",
      state: "writing",
    })
    .onConflictDoNothing()
    .returning({ id: backups.id });
  if (!created) throw new SecretError({ status: 409 });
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
  const busy = backupInProgress(items);
  if (input.action === "verify") {
    const point = items.find((item) => item.id === input.backupId);
    if (!point) throw new SecretError({ status: 404 });
    if (busy || (point.state !== "verified" && point.state !== "unavailable"))
      throw conflict();
    await tx
      .update(backups)
      .set({ state: "checking" })
      .where(and(owned, eq(backups.id, point.id)));
    await tx.insert(SecurityAudit).values({
      principalId: source.ownerId,
      projectId: source.projectId,
      environmentId: source.environmentId,
      serviceId: source.serviceId,
      subjectId: point.id,
      category: "backup",
      actor: "Owner",
      action: "Backup check requested",
    });
    return { id: point.id };
  }
  const prior = await backupSubmission(tx, source.ownerId, input.submissionId);
  if (prior) {
    if (
      prior.kind !== "manual" ||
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
