import assert from "node:assert/strict";
import test from "node:test";
import { serialize } from "@nmt/jobs";

test("payloads, results and checkpoints use bounded UTF-8 JSON without silent loss", () => {
  assert.equal(serialize({ a: "é" }, 10), '{"a":"é"}');
  assert.throws(() => serialize({ a: "é" }, 9), /byte limit/);
  const cycle = {};
  cycle.self = cycle;
  for (const value of [
    cycle,
    { key: undefined },
    [NaN],
    Infinity,
    1n,
    () => 0,
    new Date(),
    new Map(),
    Array(1),
  ]) {
    assert.throws(() => serialize(value, 256000), /JSON/);
  }
});
