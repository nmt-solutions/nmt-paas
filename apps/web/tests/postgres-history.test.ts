import assert from "node:assert/strict";
import { test } from "node:test";
import {
  historyPolicy,
  historyRetention,
  recoverableHistory,
} from "../src/services/postgres-history-policy";

test("history follows the current plan even after a paid owner downgrades", () => {
  assert.deepEqual(historyPolicy("Free", 30), {
    days: null,
    maxDays: 0,
    seconds: 21_600,
    changeLimit: 1_000_000_000,
  });
  for (const [plan, maximum] of [
    ["Starter", 7],
    ["Pro", 30],
  ] as const) {
    const policy = historyPolicy(plan);
    assert.equal(policy.seconds, 86_400);
    assert.equal(policy.days, 1);
    assert.equal(policy.changeLimit, null);
    assert.equal(policy.maxDays, maximum);
    assert.equal(historyPolicy(plan, 30).seconds, maximum * 86_400);
  }
});

const hour = 3_600_000;
const identity = { systemId: "456", timeline: 1 };
const base = { ...identity, id: "base", first: 100, from: hour };
const batch = (first: number, through: number, changes: number) => ({
  ...identity,
  id: String(first),
  first,
  next: first + 1,
  through,
  closedAt: through + 1,
  changes,
});

test("Free keeps the original base and prerequisite WAL behind the moving time and change limits", () => {
  const wal = [
    batch(100, 4 * hour, 10),
    batch(101, 7 * hour, 500_000_000),
    batch(102, 8 * hour, 499_999_990),
  ];
  const window = () =>
    recoverableHistory(historyPolicy("Free"), 9 * hour, [base], wal);
  assert.deepEqual(window(), {
    baseId: "base",
    walIds: ["100", "101", "102"],
    from: 3 * hour,
    through: 8 * hour,
    limited: false,
  });
  wal[2]!.changes++;
  assert.deepEqual(window(), {
    baseId: "base",
    walIds: ["100", "101", "102"],
    from: 4 * hour + 1,
    through: 8 * hour,
    limited: true,
  });
  wal[2]!.changes = 1_000_000_001;
  assert.equal(window(), undefined);
});

test("the earliest choice stays selectable while the owner checks a rolling window", () => {
  const policy = historyPolicy("Free");
  const wal = [batch(100, 8 * hour, 10)];
  const at = (now: number) => recoverableHistory(policy, now, [base], wal);
  const offered = at(9 * hour + 100);
  const checked = at(9 * hour + 5_000);
  assert.equal(offered?.from, checked?.from);
  assert.equal(checked?.from, 3 * hour + 60_000);
  // A delayed archive may have less than a minute of eligibility left.
  assert.equal(at(14 * hour - 100)?.from, 8 * hour);
  assert.equal(at(14 * hour + 1), undefined);
});

test("a gap cannot reopen older times excluded by the Free change limit", () => {
  const first = batch(100, 2 * hour, 400_000_000);
  const second = batch(101, 3 * hour, 400_000_000);
  const latest = batch(103, 5 * hour, 400_000_000);
  const range = recoverableHistory(
    historyPolicy("Free"),
    6 * hour,
    [base],
    [first, second, latest],
  );
  assert.deepEqual(range, {
    baseId: "base",
    walIds: ["100", "101"],
    from: first.closedAt,
    through: second.through,
    limited: true,
  });
});

test("a lost batch still counts toward the change limit until a replacement covers it", () => {
  const first = batch(100, 2 * hour, 400_000_000);
  const second = batch(101, 3 * hour, 400_000_000);
  const lost = { ...batch(102, 4 * hour, 400_000_000), unavailable: true };
  const policy = historyPolicy("Free");
  const before = recoverableHistory(
    policy,
    6 * hour,
    [base],
    [first, second, lost],
  );
  assert.equal(before?.through, second.through);
  assert.equal(before?.from, first.closedAt);
  assert.deepEqual(before?.walIds, ["100", "101"]);

  const retry = {
    ...batch(102, 5 * hour, 450_000_000),
    next: 104,
    id: "retry",
  };
  const after = recoverableHistory(
    policy,
    6 * hour,
    [base],
    [first, second, lost, retry],
  );
  assert.equal(after?.from, first.closedAt);
  assert.equal(after?.through, retry.through);
  assert.deepEqual(after?.walIds, ["100", "101", "retry"]);
});

test("only a verified chain on the same cluster and timeline reaches a named time after a gap", () => {
  const first = batch(100, 2 * hour, 400);
  const last = batch(102, 4 * hour, 400);
  const middle = batch(101, 3 * hour, 400);
  const policy = historyPolicy("Starter", 7);
  for (const gap of [
    [],
    [{ ...middle, timeline: 2 }],
    [{ ...middle, systemId: "789" }],
    [{ ...middle, through: hour }],
  ]) {
    const wal = [first, ...gap, last];
    assert.equal(
      recoverableHistory(policy, 5 * hour, [base], wal)?.through,
      2 * hour,
    );
    const next = { ...base, id: "next", first: 102, from: 3 * hour };
    assert.deepEqual(recoverableHistory(policy, 5 * hour, [base, next], wal), {
      baseId: "next",
      walIds: ["102"],
      from: 3 * hour,
      through: 4 * hour,
      limited: false,
    });
  }
  assert.equal(
    recoverableHistory(
      policy,
      7 * 24 * hour + 4 * hour + 1,
      [base],
      [first, middle, last],
    ),
    undefined,
  );
});

test("retention keeps prerequisites until a newer chain covers the whole eligible interval", () => {
  const newer = { ...base, id: "new", first: 102, from: 3 * hour };
  const wal = [
    batch(100, 2 * hour, 100),
    batch(101, 3 * hour - 1, 100),
    batch(102, 4 * hour, 100),
  ];
  const at = (now: number, bases = [base, newer]) => {
    const range = recoverableHistory(historyPolicy("Free"), now, bases, wal);
    return historyRetention(range, bases, wal);
  };
  assert.deepEqual(at(9 * hour - 1), { pin: "base", remove: [] });
  assert.deepEqual(at(9 * hour), { pin: "new", remove: ["100", "101"] });
  assert.deepEqual(at(9 * hour, [base]), { pin: "base", remove: [] });
  // Loss of every base cannot authorize cleanup.
  assert.equal(at(9 * hour, []), undefined);
});
