import assert from "node:assert/strict";
import process from "node:process";
import { json } from "node:stream/consumers";
import { URL } from "node:url";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import { RuntimeEvidence } from "../../src/services/service-hardware.ts";
import { retryWaitingStarts } from "../../src/services/resource-starts.ts";
import {
  listPools,
  provisioningHandoff,
} from "../../src/services/provisioning.ts";

// Use a new connection pool and process with only the disposable evidence.
try {
  const target = new URL(process.env.DEV_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname));
  assert.match(
    target.searchParams.get("options"),
    /^-c search_path=auth_test_[0-9a-f]+,pg_catalog$/,
  );
  assert.equal(process.env.DB_ENV, "development");
  const { operatorId, poolId, evidence, expected, retirement } = await json(
    process.stdin,
  );
  await Effect.runPromise(
    retryWaitingStarts().pipe(Effect.provideService(RuntimeEvidence, evidence)),
  );
  const observed = await Effect.runPromise(
    provisioningHandoff(operatorId, poolId),
  );
  assert.deepEqual(observed, expected);
  if (retirement) {
    const [pool] = await Effect.runPromise(listPools(operatorId));
    assert.equal(pool.heldNodes, 1);
    assert.equal(pool.heldPaise, 1250);
    const saved = pool.existingHosts[0].retirement;
    assert.equal(saved.id, retirement);
    assert.equal(saved.stage, "releasing");
    assert.equal(saved.verifiedBytes, 4096);
  }
} finally {
  await database.$client.end();
}
