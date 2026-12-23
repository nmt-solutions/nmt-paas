import "server-only";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { and, eq, inArray } from "@repo/database/drizzle-orm";
import {
  PostgresBackups as backups,
  PostgresHistory as history,
  PostgresWal as wal,
  type WalStream,
} from "@repo/database/schema";
import settings from "../config/postgres-backups.json";
import {
  BackupSpaceFull,
  RecoveryKeyUnavailable,
  UnknownUpload,
} from "./backup-objects";
import { historyRetention } from "./postgres-history-policy";
import {
  locked,
  storeFor,
  inspectPostgresBackup,
  type Attachment,
} from "./postgres-backup-broker";
import {
  archiveInterval,
  historyInventory,
  historySettings,
  offered,
  volumeScope,
  type Wal,
  type History,
  type Inventory,
} from "./postgres-backups";
import { backupScratch } from "./postgres-physical";
import { captureWal, unpackWal, WalGap } from "./postgres-wal";

function identity(row: Wal) {
  return { ...row, kind: "wal" as const };
}

function nextSegment(config: History): WalStream | undefined {
  const base = config.bases[0];
  if (!base) return;
  const { systemId, timeline } = base;
  const previous = config.verified.at(-1)?.batch;
  if (
    !previous ||
    previous.systemId !== systemId ||
    previous.timeline !== timeline ||
    (previous.next < base.first &&
      (config.row?.failure === "gap" ||
        !config.bases.some((anchor) => anchor.first <= previous.next) ||
        config.rows.some(
          (item) =>
            item.state === "unavailable" && item.batch.next <= base.first,
        )))
  )
    return base;
  return { systemId, timeline, first: previous.next };
}

async function readBatch(
  attachment: Attachment,
  row: Wal,
  signal: AbortSignal,
  target?: { data: string; first: number },
) {
  await backupScratch(attachment.connection.scratch, async (directory) => {
    const archive = join(directory, "received.tar.gz");
    const store = await storeFor(signal);
    await store.read(identity(row), row.manifest, archive);
    await unpackWal(directory, archive, row.batch, signal, target);
  });
}

async function archive(
  attachment: Attachment,
  config: History,
  stream: WalStream,
  signal: AbortSignal,
) {
  const { source, monitor, connection } = attachment;
  await backupScratch(connection.scratch, async (directory) => {
    const store = await storeFor(signal);
    const checked = new Set<string>();
    if (config.base?.manifest) {
      store.requireKey(config.base, config.base.manifest);
      checked.add(config.base.manifest.keyVersion);
      const required = new Set(config.range?.walIds);
      for (const row of config.verified) {
        if (required.has(row.id) && !checked.has(row.manifest.keyVersion)) {
          store.requireKey(identity(row), row.manifest);
          checked.add(row.manifest.keyVersion);
        }
      }
    }
    const { batch, archive } = await captureWal(
      directory,
      monitor,
      source.volumeId,
      stream,
      signal,
    );
    const id = randomUUID();
    const point = { ...source, id, batch };
    let reservation: Wal | undefined;
    try {
      const manifest = await store.publish(
        { ...point, kind: "wal" },
        archive,
        settings.keyVersion,
        async (manifest) => {
          reservation = await locked(attachment, async (tx, view) => {
            if (!view.policy.canStore(manifest.bytes))
              throw new BackupSpaceFull();
            const config = await historyInventory(tx, source, view);
            const next = nextSegment(config);
            if (
              !next ||
              next.first !== batch.first ||
              next.systemId !== batch.systemId ||
              next.timeline !== batch.timeline ||
              config.rows.some(
                (item) =>
                  item.state === "writing" &&
                  item.executionId === source.executionId,
              )
            )
              throw new WalGap();
            const [row] = await tx
              .insert(wal)
              .values({
                ...point,
                manifest,
                bytes: manifest.bytes,
                state: "writing",
              })
              .returning();
            if (!row) throw new WalGap();
            return row;
          });
        },
      );
      await readBatch(
        attachment,
        { ...point, manifest, bytes: manifest.bytes, state: "writing" },
        signal,
      );
      await locked(attachment, async (tx, view) => {
        if (view.usage.bytes > view.policy.limit) throw new BackupSpaceFull();
        const [saved] = await tx
          .update(wal)
          .set({ state: "verified" })
          .where(and(eq(wal.id, id), eq(wal.state, "writing")))
          .returning();
        if (!saved) throw new WalGap();
        const config = await historyInventory(tx, source, view);
        const selected = config.range;
        if (!selected || !selected.walIds.includes(id)) throw new WalGap();
        const [pinned] = await tx
          .update(backups)
          .set({ pinned: true })
          .where(
            and(
              view.owned,
              eq(backups.id, selected.baseId),
              eq(backups.state, "verified"),
            ),
          )
          .returning();
        if (!pinned) throw new WalGap();
        await tx
          .update(history)
          .set({
            lastArchive: view.usage.now,
            failure: null,
            executionId: source.executionId,
          })
          .where(config.owned);
      });
    } catch (error) {
      if (reservation) {
        const failed = await locked(attachment, async (tx) => {
          const [row] = await tx
            .update(wal)
            .set({ state: "failed" })
            .where(and(eq(wal.id, id), eq(wal.state, "writing")))
            .returning();
          return row;
        });
        // A timed-out PUT can still arrive after DELETE. Keep that charge.
        if (failed && !(error instanceof UnknownUpload)) {
          await store.remove(identity(failed), failed.manifest);
          await locked(attachment, (tx) =>
            tx.delete(wal).where(and(eq(wal.id, id), eq(wal.state, "failed"))),
          );
        }
      }
      throw error;
    }
  });
}

function recoveryChain(attachment: Attachment, instant: number) {
  return locked(attachment, async (tx, view) => {
    const config = await historyInventory(tx, attachment.source, view);
    const range = offered(view, config);
    if (!range || range.from > instant || range.through < instant)
      throw new WalGap();
    const base = config.bases.find((item) => item.id === range.baseId)!;
    const required = new Set(range.walIds);
    const rows: Wal[] = [];
    for (const row of config.verified) {
      if (!required.has(row.id)) continue;
      rows.push(row);
      if (row.batch.through >= instant) break;
    }
    return { base, rows };
  });
}

// Private offline inspection only. The caller cannot redirect recovery to
// a guest or overwrite an existing cluster. #71 owns target admission.
export function inspectPostgresTime(
  attachment: Attachment,
  instant: number,
  signal: AbortSignal,
): Promise<void>;
export function inspectPostgresTime<T>(
  attachment: Attachment,
  instant: number,
  signal: AbortSignal,
  inspect: (data: string) => Promise<T>,
): Promise<T>;
export async function inspectPostgresTime<T>(
  attachment: Attachment,
  instant: number,
  signal: AbortSignal,
  inspect?: (data: string) => Promise<T>,
) {
  const { base, rows } = await recoveryChain(attachment, instant);
  return inspectPostgresBackup(attachment, base.id, signal, async (data) => {
    for (const row of rows) {
      try {
        await readBatch(
          attachment,
          row,
          signal,
          inspect ? { data, first: base.first } : undefined,
        );
      } catch {
        await locked(attachment, async (tx) => {
          await tx
            .update(wal)
            .set({ state: "unavailable" })
            .where(and(eq(wal.id, row.id), eq(wal.state, "verified")));
        });
        throw new WalGap();
      }
    }
    const current = await recoveryChain(attachment, instant);
    if (
      current.base.id !== base.id ||
      current.rows.length !== rows.length ||
      rows.some((row, i) => row.id !== current.rows[i]?.id)
    )
      throw new WalGap();
    signal.throwIfAborted();
    return inspect?.(data);
  });
}

function expiration(view: Inventory, config: History) {
  const batches = config.rows
    .filter((row) => row.state === "verified" || row.state === "unavailable")
    .map((row) => ({ ...row.batch, id: row.id }));
  const plan = historyRetention(config.range, config.bases, batches);
  if (!plan || !config.range) return;
  const base = config.bases.find((item) => item.id === plan.pin)!;
  const release = view.items
    .filter(
      (point) =>
        point.pinned &&
        point.anchor &&
        point.anchor.systemId === base.systemId &&
        point.anchor.timeline === base.timeline &&
        point.anchor.first < base.first,
    )
    .map((point) => point.id);
  if (!release.length && !plan.remove.length) return;
  return { ...plan, release, through: config.range.through };
}

async function reconcile(attachment: Attachment, signal: AbortSignal) {
  const { source } = attachment;
  const plan = await locked(attachment, async (tx, view) => {
    const config = await historyInventory(tx, source, view);
    const plan = expiration(view, config);
    if (plan) {
      // Protect both anchors during the offline check. Rollover must
      // also work when the account has no room for another upload.
      await tx
        .update(backups)
        .set({ pinned: true })
        .where(
          and(
            view.owned,
            eq(backups.id, plan.pin),
            eq(backups.state, "verified"),
          ),
        );
    }
    return plan;
  });
  if (plan) {
    await inspectPostgresTime(attachment, plan.through, signal);
  }
  const removing = await locked(attachment, async (tx, view) => {
    const config = await historyInventory(tx, source, view);
    const current = expiration(view, config);
    const retry = config.rows.filter((row) => row.state === "removing");
    if (
      !plan ||
      !current ||
      plan.pin !== current.pin ||
      current.through !== plan.through
    )
      return retry;
    if (current.release.length) {
      await tx
        .update(backups)
        .set({ pinned: false })
        .where(and(view.owned, inArray(backups.id, current.release)));
    }
    if (!current.remove.length) return retry;
    const claimed = await tx
      .update(wal)
      .set({ state: "removing" })
      .where(
        and(
          inArray(wal.id, current.remove.slice(0, 1000)),
          inArray(wal.state, ["verified", "unavailable"]),
        ),
      )
      .returning();
    return [...retry, ...claimed];
  });
  // An immutable namespace in "removing" is never reusable. A timeout
  // leaves the tombstone and its reservation for the next pass.
  if (!removing.length) return;
  const store = await storeFor(signal);
  for (const row of removing.slice(0, 64)) {
    signal.throwIfAborted();
    await store.remove(identity(row), row.manifest);
    await locked(attachment, (tx) =>
      tx.delete(wal).where(and(eq(wal.id, row.id), eq(wal.state, "removing"))),
    );
  }
}

function claimHistory(attachment: Attachment) {
  const { source } = attachment;
  return locked(attachment, async (tx, view) => {
    const { row } = await historySettings(tx, source, view.plan);
    const last =
      row?.lastArchive ??
      view.items.find((point) => point.anchor)?.anchor?.from;
    const resumed = row?.executionId && row.executionId !== source.executionId;
    if (
      !row?.requested &&
      !resumed &&
      (!last || view.usage.now - last < archiveInterval)
    )
      return;
    if (!row) await tx.insert(history).values(volumeScope(source));
    return historyInventory(tx, source, view);
  });
}

async function work(
  attachment: Attachment,
  config: History,
  signal: AbortSignal,
) {
  const { source } = attachment;
  const instant = config.row?.requested;
  if (instant) {
    if (config.row?.executionId !== source.executionId) throw new WalGap();
    await inspectPostgresTime(attachment, instant, signal);
    await locked(attachment, async (tx, view) => {
      await tx
        .update(history)
        .set({ requested: null, checked: instant, checkedAt: view.usage.now })
        .where(and(config.owned, eq(history.requested, instant)));
    });
    return;
  }
  const stream = nextSegment(config);
  if (!stream) return;
  try {
    await archive(attachment, config, stream, signal);
  } catch (error) {
    if (error instanceof BackupSpaceFull && !signal.aborted)
      await reconcile(attachment, signal);
    throw error;
  }
  await reconcile(attachment, signal);
}

export const archiveCycle = Effect.fn("postgresWalArchive")(function* (
  attachment: Attachment,
) {
  const config = yield* Effect.tryPromise(() => claimHistory(attachment));
  if (!config) return;
  yield* Effect.tryPromise({
    try: (signal) => work(attachment, config, signal),
    catch: (error) => {
      if (error instanceof RecoveryKeyUnavailable) return "key" as const;
      if (error instanceof BackupSpaceFull) return "space" as const;
      return error instanceof WalGap ? ("gap" as const) : ("archive" as const);
    },
  }).pipe(
    Effect.catch((failure) =>
      Effect.tryPromise(() =>
        locked(attachment, async (tx, view) => {
          // A request queued during a failed upload belongs to the next pass.
          const checking = config.row?.requested;
          await tx
            .update(history)
            .set({
              failure,
              requested: checking ? null : undefined,
              checked: null,
              checkedAt: null,
              lastArchive: checking ? undefined : view.usage.now,
            })
            .where(config.owned);
        }),
      ),
    ),
  );
});
