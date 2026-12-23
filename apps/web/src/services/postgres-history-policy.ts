import "server-only";
import type { WalAnchor, WalBatch } from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";

export function historyPolicy(plan: string, requestedDays?: number | null) {
  const terms = planTerms(plan).postgresql;
  const maxDays = Math.floor(terms.maxRestoreHistorySeconds / 86_400);
  const defaultDays =
    catalog.postgresqlCatalog.defaultPaidHistorySeconds / 86_400;
  const days = maxDays ? Math.min(requestedDays ?? defaultDays, maxDays) : null;
  return {
    days,
    maxDays,
    seconds: days ? days * 86_400 : terms.maxRestoreHistorySeconds,
    changeLimit: terms.maxRestoreHistoryChangeBytes,
  };
}

type Base = WalAnchor & { id: string };
type Batch = WalBatch & { id: string; unavailable?: boolean };
type Window = {
  baseId: string;
  walIds: string[];
  from: number;
  through: number;
  limited: boolean;
};

function continues(batch: Batch, previous: Batch) {
  return (
    batch.systemId === previous.systemId &&
    batch.timeline === previous.timeline &&
    batch.first === previous.next &&
    batch.through >= previous.closedAt
  );
}

function changeCutoff(wal: readonly Batch[], limit: number | null) {
  if (limit === null) return 0;
  // After a missing batch is detected, capture can restart at an earlier
  // segment. Count the newer, wider capture once, even if the older
  // object's reservation is still held.
  const newest = [...wal].sort((a, b) => b.through - a.through);
  const covered = new Map<string, WalBatch>();
  let changes = 0;
  for (const item of newest) {
    const stream = `${item.systemId}:${item.timeline}`;
    const later = covered.get(stream);
    if (later && item.first >= later.first && item.next <= later.next) continue;
    covered.set(stream, item);
    changes += item.changes;
    // Exclude the entire crossing batch from selection. Replay can still
    // need these records between the base and the first eligible instant.
    if (changes > limit) return item.closedAt;
  }
  return 0;
}

function available(
  cutoff: number,
  earliest: number,
  bases: readonly Base[],
  run: readonly Batch[],
): Window | undefined {
  const first = run[0]!;
  const last = run.at(-1)!;
  if (earliest > last.through) return;
  // Use the newest base that covers the cutoff. If none does, start
  // with the oldest available one. A base can end inside a WAL batch.
  let base: Base | undefined;
  for (const candidate of bases) {
    if (
      candidate.systemId !== first.systemId ||
      candidate.timeline !== first.timeline ||
      candidate.first < first.first ||
      candidate.first >= last.next ||
      candidate.from > last.through
    )
      continue;
    if (
      !base ||
      (base.from > earliest
        ? candidate.from < base.from
        : candidate.from <= earliest && candidate.first > base.first)
    )
      base = candidate;
  }
  if (!base) return;
  // The clock moves between displaying Earliest and verifying the choice.
  // Round only that moving boundary inward, never beyond archived data.
  const startTime = Math.max(base.from, earliest);
  const from =
    startTime === cutoff
      ? Math.min(Math.ceil(cutoff / 60_000) * 60_000, last.through)
      : startTime;
  const start = run.findIndex((batch) => batch.next > base.first);
  return {
    baseId: base.id,
    walIds: run.slice(start).map((item) => item.id),
    from,
    through: last.through,
    limited: earliest > Math.max(cutoff, base.from),
  };
}

export function recoverableHistory(
  policy: ReturnType<typeof historyPolicy>,
  now: number,
  bases: readonly Base[],
  batches: readonly Batch[],
) {
  // A gap limits replay, but it does not undo later database changes.
  const cutoff = now - policy.seconds * 1000;
  const earliest = Math.max(cutoff, changeCutoff(batches, policy.changeLimit));
  const wal = batches.filter((item) => !item.unavailable);
  // Walk each verified run once, even on Pro with hundreds of bases.
  let selected: Window | undefined;
  let start = 0;
  while (start < wal.length) {
    let end = start;
    while (end < wal.length) {
      const item = wal[end]!;
      if (
        item.next <= item.first ||
        item.closedAt < item.through ||
        item.through > now ||
        (end > start && !continues(item, wal[end - 1]!))
      )
        break;
      end++;
    }
    if (end === start) {
      start++;
      continue;
    }
    const range = available(cutoff, earliest, bases, wal.slice(start, end));
    if (range && (!selected || range.through > selected.through))
      selected = range;
    start = end;
  }
  return selected;
}

export function historyRetention(
  range: ReturnType<typeof recoverableHistory>,
  bases: readonly Base[],
  batches: readonly Batch[],
) {
  if (!range) return;
  const base = bases.find((item) => item.id === range.baseId);
  if (!base) return;
  // Never trim by upload date or change count alone. The segment carrying
  // the end of the replacement base can share a batch with later records.
  const remove = batches
    .filter(
      (item) =>
        item.systemId === base.systemId &&
        item.timeline === base.timeline &&
        item.next <= base.first,
    )
    .map((item) => item.id);
  return { pin: base.id, remove };
}
