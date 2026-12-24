import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { db, published } from "./task-submission-fixture";

const { ownerNotices } = await import("../src/services/owner-notices");

test("exhaustion belongs to the owner and allowance, even without an Account visit", async () => {
  const { ownerId } = await published();
  const other = await published();
  await db.query(
    `insert into "MonthlyComputeGrants" ("ownerId","monthStart","catalogVersion","includedMilliCuMs")
    values ($1,date_trunc('month', now() at time zone 'UTC'),'fixture',1000)`,
    [ownerId],
  );
  const exhaust = () =>
    db.query(
      `update "MonthlyComputeGrants" set "usedMilliCuMs"="includedMilliCuMs" where "ownerId"=$1`,
      [ownerId],
    );
  await exhaust();
  await exhaust();
  const history = () => Effect.runPromise(ownerNotices(ownerId));
  const first = await history();
  assert.equal(first.emailEnabled, false);
  assert.deepEqual(
    first.items.map((item) => item.event),
    ["exhausted"],
  );
  assert.deepEqual(
    (await Effect.runPromise(ownerNotices(other.ownerId))).items,
    [],
  );
  await db.query(
    `update "MonthlyComputeGrants" set "includedMilliCuMs"=2000 where "ownerId"=$1`,
    [ownerId],
  );
  await exhaust();
  const latest = await history();
  assert.equal(latest.items.length, 2);
  assert.equal(latest.items[1]?.id, first.items[0]?.id);
});
