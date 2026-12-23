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
type Batch = WalBatch & { id: string };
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

function available(
  policy: ReturnType<typeof historyPolicy>,
  now: number,
  bases: readonly Base[],
  run: readonly Batch[],
): Window | undefined {
  const first = run[0]!;
  const last = run.at(-1)!;
  const cutoff = now - policy.seconds * 1000;
  let earliest = cutoff;
  if (policy.changeLimit !== null) {
    let changes = 0;
    for (let i = run.length - 1; i >= 0; i--) {
      const item = run[i]!;
      changes += item.changes;
      if (changes > policy.changeLimit) {
        // Exclude the whole crossing batch, including commits between
        // the witness and the switch. It can still be needed for replay.
        earliest = Math.max(cutoff, item.closedAt);
        break;
      }
    }
  }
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
  const from = Math.max(base.from, earliest);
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
  wal: readonly Batch[],
) {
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
    const range = available(policy, now, bases, wal.slice(start, end));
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
