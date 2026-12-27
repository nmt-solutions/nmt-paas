import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdtemp,
  writeFile,
  readFile,
  lstat,
  rm,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import { setTimeout as delay } from "node:timers/promises";
import * as Effect from "effect/Effect";
import { once } from "node:events";
import { createServer } from "node:http";
import { json } from "node:stream/consumers";
import { signingKey } from "../../../tests/node-credentials.mjs";
import { Client } from "pg";
import { testNode } from "../../../tests/preflight-fixture";
import { existingHostFixture } from "../../../tests/existing-host-fixture";
import { fixtureEvidence } from "../test/hardware-evidence";
import { disposableMachine, maasFixture } from "../test/console/maas";

const connectionString = process.env.AUTH_TEST_DATABASE_URL;
assert.ok(
  connectionString &&
    new URL(connectionString).searchParams
      .get("options")
      ?.startsWith("-c search_path=auth_test_"),
);
Object.assign(process.env, {
  DB_ENV: "development",
  DOTENV_CONFIG_PATH: "__no_dotenv__",
  // Let this disposable schema supply a controlled PostgreSQL clock.
  DEV_DATABASE_URL: connectionString + ",pg_catalog",
  PROD_DATABASE_URL: "postgres://postgres@127.0.0.1:1/unused",
  BASE_DOMAIN: "fixture.invalid",
});
const db = new Client({ connectionString: process.env.DEV_DATABASE_URL });
await db.connect();
after(() => db.end());

const { saveHardware, RuntimeEvidence } =
  await import("../src/services/service-hardware");
const { requestStart, cancelStart, startStatus, retryWaitingStarts } =
  await import("../src/services/resource-starts");

async function fixture() {
  const node = testNode();
  const scope = {
    nodeId: randomUUID(),
    hostId: randomBytes(32).toString("hex"),
    ownerId: randomUUID(),
    challenge: randomUUID(),
    action: "check",
  };
  const evidence = fixtureEvidence();
  for (const profile of evidence.profiles) {
    profile.measurements.hostId = scope.hostId;
  }
  await db.query(
    `INSERT INTO "WorkloadNodes"
    (id,"ownerId",name,"hostId","publicKey","bundleDigest","enrolledAt")
    VALUES ($1,$2,'Private',$3,$4,repeat('3',64),now())`,
    [scope.nodeId, scope.ownerId, scope.hostId, node.publicKey],
  );
  async function refresh(change: Partial<typeof node.evidence> = {}) {
    Object.assign(node.evidence, change);
    scope.challenge = randomUUID();
    await db.query(
      `UPDATE "WorkloadNodes" SET challenge=$2,receipt=$3, action='check',
      revision=revision+1,"startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp() WHERE id=$1`,
      [scope.nodeId, scope.challenge, node.sign(scope)],
    );
  }
  await refresh();
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(
      effect.pipe(Effect.provideService(RuntimeEvidence, evidence)),
    );

  async function service(
    ownerId: string,
    kind: "frontend" | "job" | "database" = "frontend",
  ) {
    const {
      rows: [row],
    } = await db.query(
      `WITH project AS (
      INSERT INTO "Projects" ("userId","createdBy",name) VALUES ($1,$1,'Shop') RETURNING id)
      INSERT INTO "ProjectServices" ("projectId","createdBy",kind,name)
      SELECT id,$1,$2,'Inventory' FROM project RETURNING "projectId",id AS "serviceId"`,
      [ownerId, kind],
    );
    const target = {
      projectId: Number(row.projectId),
      serviceId: String(row.serviceId),
    };
    const input = {
      ...target,
      requestId: randomUUID(),
      catalogVersion: "2026-11-07.3",
      profileId: kind === "database" ? "pg-0.25" : "free-256",
      storageBytes: kind === "database" ? 1_000_000_000 : 256_000_000,
    };
    await run(saveHardware(ownerId, input));
    return {
      ownerId,
      input,
      target,
      start: () => run(requestStart(ownerId, input)),
      read: () => run(startStatus(ownerId, target)),
      cancel: () =>
        run(cancelStart(ownerId, { ...target, requestId: input.requestId })),
    };
  }
  return {
    node,
    scope,
    evidence,
    refresh,
    service,
    run,
    retry: () => run(retryWaitingStarts()),
  };
}

async function provisioningFixture(costPaise = 1250) {
  const setup = await fixture();
  // None of these independently measured hosts has enrolled yet.
  const id = randomUUID();
  const operatorId = randomUUID();
  const candidates = Array.from({ length: 6 }, () =>
    randomBytes(32).toString("hex"),
  );
  await db.query(
    `INSERT INTO "ProvisioningPools" (id, "operatorId",name,"costPaise")
     VALUES ($1,$2,'North',$3)`,
    [id, operatorId, costPaise],
  );
  const profile = setup.evidence.profiles[0]!;
  setup.evidence.profiles = [];
  for (const hostId of candidates) {
    const copy = structuredClone(profile);
    copy.measurements.hostId = hostId;
    setup.evidence.profiles.push(copy);
    await db.query(
      `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
       VALUES ($1,$2,repeat('3',64),false)`,
      [id, hostId],
    );
  }
  const { savePool, listPools, provisioningHandoff } =
    await import("../src/services/provisioning");
  const edit = {
    id,
    revision: 0,
    enabled: true,
    maxNodes: 4,
    budgetPaise: 5000,
    costApproved: true,
  };
  return {
    ...setup,
    candidates,
    operatorId,
    edit,
    save: (input: typeof edit) => setup.run(savePool(operatorId, input)),
    policy: async () => (await setup.run(listPools(operatorId)))[0]!,
    plans: () => setup.run(provisioningHandoff(operatorId, id)),
    restart: (expected: unknown, retirement?: string) => {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "./tests/server-only.mjs",
          "--import",
          "tsx",
          "tests/fixtures/replay-provisioning.mjs",
        ],
        {
          input: JSON.stringify({
            operatorId,
            poolId: id,
            evidence: setup.evidence,
            expected,
            retirement,
          }),
          timeout: 45000,
          windowsHide: true,
        },
      );
      assert.equal(result.status, 0, result.stderr.toString());
    },
  };
}

async function plannedHost(
  t: TestContext,
  maas?: ReturnType<typeof disposableMachine>,
) {
  const pool = await provisioningFixture();
  const owner = await pool.service(randomUUID());
  await pool.save({ ...pool.edit, maxNodes: 1, budgetPaise: 1250 });
  await owner.start();
  const [plan] = await pool.plans();
  assert.ok(plan);
  const host = await existingHostFixture(plan.hostId);
  t.after(host.close);
  host.approval.poolId = pool.edit.id;
  host.approval.ownerId = pool.operatorId;
  const previous = process.env;
  process.env = {
    ...previous,
    WORKLOAD_NODE_CONNECTIONS: JSON.stringify([host.route]),
    PROVISIONER_DATABASE_URL: previous.DEV_DATABASE_URL,
  };
  t.after(() => {
    process.env = previous;
  });
  const { manageExistingHost } = await import("../src/services/existing-host");
  const { listNodes } = await import("../src/services/node-enrollment");
  const input = {
    id: plan.id,
    revision: 1,
    attempt: 0,
    action: "add" as const,
  };
  const submit = (
    selection: Parameters<typeof manageExistingHost>[1] = input,
  ) => pool.run(manageExistingHost(pool.operatorId, selection));
  await db.query(
    `INSERT INTO "ExistingHosts" ("hostId","poolId","bundleDigest","nodeId",name,"publicKey",endpoint,template,
      "maasControllerId","maasSystemId","maasHardwareUuid","maasDiskSerial")
    VALUES ($1,$2,$3,$4,'Elm',$5,$6,'existing-linux-v1',$7,$8,$9,$10)`,
    [
      plan.hostId,
      pool.edit.id,
      plan.bundleDigest,
      host.approval.nodeId,
      host.node.publicKey,
      host.route.baseUrl,
      maas?.controllerId,
      maas?.systemId,
      maas?.hardwareUuid,
      maas?.diskSerial,
    ],
  );
  return {
    pool,
    owner,
    host,
    plan,
    submit,
    input,
    nodes: () => pool.run(listNodes(pool.operatorId)),
  };
}

async function plannedMaas(t: TestContext) {
  const machine = disposableMachine();
  const setup = await plannedHost(t, machine);
  const { pool, host, plan } = setup;
  const controller = await maasFixture(host, machine);
  t.after(controller.close);
  process.env.MAAS_API_KEY = controller.credential;
  const { MaasReview } = await import("../src/services/maas");
  const { manageExistingHost } = await import("../src/services/existing-host");
  const { listPools } = await import("../src/services/provisioning");
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    pool.run(effect.pipe(Effect.provideService(MaasReview, controller.review)));
  return {
    ...setup,
    ...controller,
    status: async () =>
      (await run(listPools(pool.operatorId)))[0]!.existingHosts[0]!,
    provision: (attempt: number, revision = 1) =>
      run(
        manageExistingHost(pool.operatorId, {
          id: plan.id,
          revision,
          attempt,
          action: attempt === 0 ? "provision" : "check-maas",
        }),
      ),
  };
}

async function enrolledWorker(t: TestContext) {
  const setup = await plannedMaas(t);
  const { host, plan, pool, state, review } = setup;
  await setup.provision(0);
  state.status = "Deployed";
  await setup.provision(1);
  assert.equal((await setup.status()).state, "enrolled");
  const { retireWorker } = await import("../src/services/worker-retirement");
  const { MaasReview } = await import("../src/services/maas");
  const input = {
    id: plan.id,
    revision: 1,
    attempt: 0,
    nodeRevision: 1,
    action: "retire" as const,
  };
  const session = { verified: true };
  const submit = (
    selection: Parameters<typeof retireWorker>[1],
    operatorId = pool.operatorId,
    approval: unknown = review,
  ) =>
    pool.run(
      retireWorker(
        operatorId,
        selection,
        Effect.sync(() => session.verified),
      ).pipe(Effect.provideService(MaasReview, approval)),
    );
  const progress = async () => (await setup.status()).retirement;
  return {
    ...setup,
    submit,
    input,
    progress,
    session,
    nodeId: host.approval.nodeId,
  };
}

test("retirement requires current, independent approval and durably prohibits resuming or revoking the cleanup identity", async (t) => {
  const { pool, nodeId, input, submit, progress, nodes, review, owner, host } =
    await enrolledWorker(t);
  await assert.rejects(submit(input, randomUUID()));
  await assert.rejects(submit({ ...input, revision: 0 }));
  await assert.rejects(submit({ ...input, nodeRevision: 0 }));
  for (const change of [
    { role: "sample" },
    { role: "controller" },
    { role: "database" },
    { diskSerial: randomUUID() },
    { witness: review.api },
  ]) {
    await assert.rejects(
      submit(input, pool.operatorId, {
        ...review,
        retirement: { ...review.retirement, ...change },
      }),
    );
  }
  await assert.rejects(submit(input, pool.operatorId, {}));
  assert.equal((await nodes())[0]?.draining, false);
  const results = await Promise.allSettled([submit(input), submit(input)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await progress())?.stage, "draining");
  const { manageNode } = await import("../src/services/node-enrollment");
  for (const action of ["resume", "check", "revoke"] as const) {
    await assert.rejects(
      pool.run(
        manageNode(pool.operatorId, { id: nodeId, revision: 2, action }),
      ),
    );
  }
  // A stale replica must not be able to clear the drain or discard the ledger.
  await assert.rejects(
    db.query('UPDATE "WorkloadNodes" SET "drainingAt"=null WHERE id=$1', [
      nodeId,
    ]),
    /retirement/i,
  );
  await assert.rejects(
    db.query('DELETE FROM "WorkerRetirements" WHERE "nodeId"=$1', [nodeId]),
    /retirement/i,
  );
  await pool.retry();
  assert.equal((await owner.read())?.state, "waiting");
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal(host.cleaned, false);
  await owner.cancel();
});

test("worker retirement leaves protected machines, backups, database history and occupied disks alone", async (t) => {
  const { state, nodeId, owner, input, submit, pool, nodes, host, disk } =
    await enrolledWorker(t);
  for (const role of ["controller", "sample", "persistent-database"]) {
    state.role = role;
    await assert.rejects(submit(input));
  }
  state.role = "disposable-ephemeral-worker";
  state.protectedData = true;
  await assert.rejects(submit(input));
  state.protectedData = false;
  await db.query(
    'INSERT INTO "NodeOccupancy" ("ownerId","nodeId","dataBytes") VALUES ($1,$2,4096)',
    [owner.ownerId, nodeId],
  );
  await assert.rejects(submit(input));
  await db.query('DELETE FROM "NodeOccupancy" WHERE "nodeId"=$1', [nodeId]);
  await db.query(
    `UPDATE "ResourceStarts" SET workload='database',state='released',"nodeId"=$2
    WHERE "requestId"=$1`,
    [owner.input.requestId, nodeId],
  );
  await assert.rejects(submit(input));
  assert.equal((await nodes())[0]?.draining, false);
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal(host.cleaned, false);
  assert.equal(disk.includes("disposable-canary"), true);
});

test("worker retirement cannot lose an issued assignment even when the guest has disappeared and the fence passes", async (t) => {
  const { pool, input, submit, state, host, owner, nodes } =
    await enrolledWorker(t);
  const { checkExecution, reconcileExecutions } =
    await import("../src/services/bounded-executions");
  await pool.retry();
  await pool.run(
    checkExecution(owner.ownerId, { ...owner.input, action: "start" }),
  );
  assert.equal(host.node.vms.size, 1);
  await submit(input);
  host.node.failure = "lost-stop";
  await pool.run(reconcileExecutions("cleanupOnly"));
  assert.equal(host.node.vms.size, 0);
  assert.equal((await nodes())[0]?.reservations, 1);
  state.fenced = true;
  // Model a partial recovery of the disposable ledger, losing the guest
  // record. A fresh, otherwise valid machine report cannot fill that gap.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=null,state='released',"nodeId"=null
    WHERE "requestId"=$1`,
    [owner.input.requestId],
  );
  await assert.rejects(submit({ ...input, nodeRevision: 2, action: "check" }));
  assert.equal(host.cleaned, false);
  assert.equal((await nodes())[0]?.revoked, false);
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
});

test("worker retirement preserves price and capacity across restart, contention, ambiguous release and exact rejection", async (t) => {
  const { pool, input, submit, progress, state, disk, owner, plan, nodes } =
    await enrolledWorker(t);
  await submit(input);
  state.fenced = true;
  const check = { ...input, nodeRevision: 2, action: "check" as const };
  const checks = await Promise.allSettled([submit(check), submit(check)]);
  assert.equal(checks.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal((await progress())?.stage, "revoked");
  assert.equal((await nodes())[0]?.revoked, true);
  disk.fill(0);
  const release = {
    ...input,
    nodeRevision: 3,
    attempt: 1,
    action: "release" as const,
  };
  state.reject = true;
  const winners = await Promise.allSettled([submit(release), submit(release)]);
  assert.equal(winners.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = state.rejectedCommand;
  assert.ok(rejected);
  assert.equal((await progress())?.stage, "releasing");
  state.reject = false;
  const reconcile = { ...release, attempt: 2, action: "reconcile" as const };
  // Ready without a correlated receipt cannot release a node slot.
  state.status = "Ready";
  state.owner = null;
  state.allocation = null;
  state.deployment = null;
  await submit(reconcile);
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  pool.restart([], (await progress())!.id);
  state.status = "Deployed";
  state.owner = "pool-operator";
  state.allocation = plan.id;
  state.deployment = plan.id;
  state.rejectedProof = randomUUID();
  await submit({ ...reconcile, attempt: 3 });
  assert.equal(state.releaseCommand, null);
  assert.equal(state.prematureRetry, false);
  state.rejectedProof = rejected;
  const retry = { ...reconcile, attempt: 4 };
  await Promise.allSettled([submit(retry), submit(retry), submit(retry)]);
  assert.equal((await progress())?.stage, "released");
  assert.notEqual(state.releaseCommand, rejected);
  assert.equal(state.status, "Ready");
  assert.equal(state.duplicate, false);
  await assert.rejects(submit(retry));
  await assert.rejects(
    db.query(
      'UPDATE "WorkerRetirements" SET stage=\'draining\' WHERE "operationId"=$1',
      [plan.id],
    ),
    /retirement/i,
  );
  assert.equal((await pool.policy()).heldNodes, 0);
  assert.equal((await pool.policy()).heldPaise, 1250);
  await owner.cancel();
  const next = await pool.service(randomUUID());
  await next.start();
  assert.deepEqual(await pool.plans(), []);
  await pool.save({
    ...pool.edit,
    revision: 1,
    maxNodes: 1,
    budgetPaise: 2500,
  });
  await pool.retry();
  const [other] = await pool.plans();
  assert.ok(other);
  assert.notEqual(other.hostId, plan.hostId);
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 2500);
  await next.cancel();
});

test("a Ready worker stays held after a lost release until the disk and original receipt agree", async (t) => {
  const { input, submit, state, disk, pool, progress, owner } =
    await enrolledWorker(t);
  await submit(input);
  state.fenced = true;
  await submit({ ...input, action: "check", nodeRevision: 2 });
  disk.fill(0);
  state.loseRelease = true;
  await submit({ ...input, action: "release", nodeRevision: 3, attempt: 1 });
  assert.equal(state.status, "Ready");
  const { releaseCommand, scanId, releasedRetirement } = state;
  assert.ok(releaseCommand);
  assert.equal(releasedRetirement, (await progress())?.id);

  const reconcile = (attempt: number) =>
    submit({ ...input, action: "reconcile", nodeRevision: 3, attempt });
  const stillHeld = async () => {
    assert.equal((await progress())?.stage, "releasing");
    assert.equal((await pool.policy()).heldNodes, 1);
    assert.equal((await pool.policy()).heldPaise, 1250);
    assert.equal(state.duplicate, false);
  };

  // Reproduce the failed P18 observation on the in-memory disk only.
  disk.write("disposable-canary");
  await reconcile(2);
  assert.equal((await progress())?.problem, "disk");
  await stillHeld();
  disk.fill(0);
  state.scanId = randomUUID();
  await reconcile(3);
  await stillHeld();
  state.scanId = scanId;
  state.releasedRetirement = randomUUID();
  await reconcile(4);
  await stillHeld();

  state.releasedRetirement = releasedRetirement;
  await reconcile(5);
  assert.equal((await progress())?.stage, "released");
  assert.equal((await pool.policy()).heldNodes, 0);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal(state.releaseCommand, releaseCommand);
  assert.equal(state.duplicate, false);
  await owner.cancel();
});

test("worker retirement rejects delayed authority, stale proofs and a disk switched during the independent scan", async (t) => {
  const {
    input,
    submit,
    state,
    host,
    pool,
    disk,
    owner,
    progress,
    machine,
    session,
  } = await enrolledWorker(t);
  await submit(input);
  const check = { ...input, action: "check" as const, nodeRevision: 2 };
  state.fenced = true;
  const duringScan = async (
    selection: Parameters<typeof submit>[0],
    change: () => Promise<void>,
  ) => {
    let resume!: () => void;
    state.pauseWitness = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const seen = new Promise<void>((resolve) => {
      state.observed = resolve;
    });
    const pending = submit(selection);
    try {
      await Promise.race([seen, pending]);
      await change();
    } finally {
      resume();
      state.pauseWitness = undefined;
      state.observed = undefined;
      await pending;
    }
  };
  await duringScan(check, () =>
    pool.save({ ...pool.edit, revision: 1, maxNodes: 1, budgetPaise: 1250 }),
  );
  assert.equal(host.cleaned, false);
  assert.equal((await progress())?.stage, "draining");
  await assert.rejects(submit({ ...check, attempt: 1 }));
  // A crashed worker's delayed proof cannot displace its successor.
  await duringScan({ ...check, revision: 2, attempt: 1 }, async () => {
    await db.query(
      `UPDATE "WorkerRetirements" SET "checkingAt"=clock_timestamp()-interval '61 seconds'
      WHERE "operationId"=$1`,
      [input.id],
    );
    state.staleChallenge = true;
    state.pauseWitness = undefined;
    await submit({ ...check, revision: 2, attempt: 2 });
  });
  assert.equal(host.cleaned, false);
  assert.equal((await progress())?.stage, "draining");
  state.staleChallenge = false;
  await submit({ ...check, revision: 2, attempt: 3 });
  assert.equal(host.cleaned, true);
  disk.fill(0);
  const release = {
    ...input,
    action: "release" as const,
    revision: 2,
    nodeRevision: 3,
    attempt: 4,
  };
  state.truncated = true;
  await submit(release);
  assert.equal((await progress())?.problem, "disk");
  state.truncated = false;
  const fence = state.fenceId;
  state.fenceId = randomUUID();
  await submit({ ...release, attempt: 5 });
  assert.equal(state.releaseCommand, null);
  state.fenceId = fence;
  await duringScan({ ...release, attempt: 6 }, async () => {
    state.serial = randomUUID();
  });
  assert.equal(state.releaseCommand, null);
  assert.equal((await pool.policy()).heldNodes, 1);
  state.serial = machine.diskSerial;
  // The operator must be able to remove the retired manager's private
  // routing and signing material before the independent disk check.
  delete process.env.WORKLOAD_NODE_CONNECTIONS;
  await duringScan({ ...release, attempt: 7 }, async () => {
    session.verified = false;
  });
  assert.equal(state.releaseCommand, null);
  assert.equal((await progress())?.stage, "revoked");
  session.verified = true;
  await submit({ ...release, attempt: 8 });
  assert.equal((await progress())?.stage, "released");
  await owner.cancel();
});

test("MAAS credentials alone cannot authorize a controller and only the reviewed private route can hold one paid slot across restart", async (t) => {
  const {
    pool,
    submit,
    input,
    plan,
    state,
    provision,
    status,
    nodes,
    owner,
    host,
  } = await plannedMaas(t);
  await assert.rejects(submit({ ...input, action: "provision" }));
  assert.equal(state.status, "Ready");
  state.privateBmc = false;
  await provision(0);
  assert.equal((await status()).maasBlocked, true);
  assert.equal(state.allocation, null);
  state.privateBmc = true;
  state.loseAllocation = true;
  const claims = await Promise.allSettled([
    provision(1),
    provision(1),
    provision(1),
  ]);
  assert.equal(
    claims.filter((claim) => claim.status === "fulfilled").length,
    1,
  );
  assert.equal((await status()).maasBlocked, false);
  assert.equal(state.allocation, plan.id);
  pool.restart([{ ...plan, state: "uncertain" }]);
  await assert.rejects(provision(1));
  await assert.rejects(submit({ ...input, attempt: 2, action: "cleanup" }));
  await provision(2);
  assert.equal(state.deployment, plan.id);
  assert.equal((await status()).maasStage, "installing");
  assert.equal(host.operation, undefined);
  state.status = "Deployed";
  await provision(3);
  assert.equal((await nodes()).length, 1);
  assert.equal((await status()).state, "enrolled");
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal(state.duplicate, false);
  await pool.retry();
  assert.equal((await owner.read())?.state, "reserved");
  await owner.cancel();
});

test("MAAS rechecks disk identity after bootstrap before publishing capacity", async (t) => {
  const { host, machine, nodes, owner, plan, pool, provision, state, status } =
    await plannedMaas(t);
  await provision(0);
  assert.equal(state.deployment, plan.id);
  state.status = "Deployed";

  // Change the inventory report while the manager's signed reply is in flight.
  let resume!: () => void;
  host.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const enrollment = provision(1);
  try {
    for (let i = 0; i < 250 && !host.operation; i++) {
      await delay(20);
    }
    assert.equal(host.operation, plan.id);
    state.serial = randomUUID();
  } finally {
    resume();
  }
  await enrollment;

  assert.equal((await status()).maasBlocked, true);
  assert.deepEqual(await nodes(), []);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal((await owner.read())?.state, "waiting");

  state.serial = machine.diskSerial;
  await provision(2);
  assert.equal((await status()).state, "enrolled");
  assert.equal((await nodes()).length, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal(state.duplicate, false);
  assert.equal(host.duplicate, false);
  await owner.cancel();
});

test("MAAS retries a lost command only after matching inventory and independent proof the exact command was rejected", async (t) => {
  const { state, provision, plan, owner, host, pool } = await plannedMaas(t);
  state.reject = true;
  await provision(0);
  const rejected = state.rejectedCommand;
  assert.ok(rejected);
  state.reject = false;
  state.rejectedProof = randomUUID();
  await provision(1);
  assert.equal(state.allocation, null);
  state.rejectedProof = rejected;
  state.loseAllocation = true;
  await provision(2);
  assert.equal(state.allocation, plan.id);
  state.reject = true;
  await provision(3);
  assert.notEqual(state.rejectedCommand, rejected);
  state.reject = false;
  await provision(4);
  assert.equal(state.deployment, null);
  state.rejectedProof = state.rejectedCommand;
  await provision(5);
  assert.equal(state.deployment, plan.id);
  assert.equal(state.prematureRetry, false);
  assert.equal(host.operation, undefined);
  await owner.cancel();
  await assert.rejects(provision(6));
  assert.equal((await pool.policy()).heldPaise, 1250);
});

test("MAAS holds incompatible or ambiguous inventory and rechecks policy after allocation", async (t) => {
  const { state, status, provision, host, plan, pool, owner, nodes, review } =
    await plannedMaas(t);
  let attempt = 0;
  const { certificate } = review.api;
  const accessCertificate = review.access.certificate;
  review.api.certificate = accessCertificate;
  review.access.certificate = certificate;
  await provision(attempt++);
  assert.equal((await status()).maasBlocked, true);
  review.api.certificate = certificate;
  review.access.certificate = accessCertificate;
  const original = { ...state };
  for (const change of [
    { version: "3.6.0" },
    { rack: "other1" },
    { extraMachine: true },
    { serial: "unapproved" },
    { bmcAddress: "10.46.0.17" },
    { locked: true },
    { architecture: "arm64/generic" },
  ]) {
    Object.assign(state, original, change);
    await provision(attempt++);
    assert.equal(state.allocation, null);
    assert.equal((await status()).maasBlocked, true);
  }
  Object.assign(state, original);
  let resume!: () => void;
  state.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const pending = provision(attempt++);
  try {
    for (let i = 0; i < 100 && !state.allocation; i++) {
      await delay(20);
    }
    assert.equal(state.allocation, plan.id);
    await pool.save({ ...pool.edit, revision: 1, enabled: false });
  } finally {
    resume();
  }
  await assert.rejects(pending);
  await assert.rejects(provision(attempt, 2));
  assert.equal(state.deployment, null);
  assert.equal(host.operation, undefined);
  assert.deepEqual(await nodes(), []);
  await owner.cancel();
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
});

test("MAAS takeover cannot rewind an issued command or accept a late allocation reply after a newer deployment", async (t) => {
  const { state, provision, plan, status, nodes, pool, owner } =
    await plannedMaas(t);
  let resume!: () => void;
  state.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const first = provision(0);
  try {
    for (let i = 0; i < 100 && !state.allocation; i++) {
      await delay(20);
    }
    assert.equal(state.allocation, plan.id);
    await assert.rejects(provision(1));
    await assert.rejects(
      db.query(
        `UPDATE "ProvisioningOperations" SET "maasStage"=NULL,"maasCommandId"=NULL WHERE id=$1`,
        [plan.id],
      ),
      /MAAS/,
    );
    await db.query(
      `UPDATE "ProvisioningOperations" SET "checkingAt"=clock_timestamp()-interval '61 seconds' WHERE id=$1`,
      [plan.id],
    );
    await provision(1);
    assert.equal(state.deployment, plan.id);
  } finally {
    resume();
  }
  await first;
  assert.equal((await status()).maasStage, "installing");
  assert.equal((await status()).maasBlocked, false);
  assert.deepEqual(await nodes(), []);
  state.status = "Deployed";
  await provision(2);
  assert.equal(state.duplicate, false);
  assert.equal((await nodes()).length, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  await owner.cancel();
});

test("MAAS inventory excludes the controller and the quarantined P18 target, and cannot bypass approval as an existing host", async (t) => {
  const machine = disposableMachine();
  const inventory = await provisioningFixture();
  for (const systemId of ["dxhy4x", "rebrww", machine.controllerId]) {
    await assert.rejects(
      db.query(
        `INSERT INTO "ExistingHosts" ("hostId","poolId","bundleDigest","nodeId",name,"publicKey",endpoint,template,
          "maasControllerId","maasSystemId","maasHardwareUuid","maasDiskSerial")
         VALUES ($1,$2,repeat('3',64),gen_random_uuid(),'Oak',$3,'https://127.0.0.1:1/api/v1','existing-linux-v1',$4,$5,$6,$7)`,
        [
          inventory.candidates[0],
          inventory.edit.id,
          randomBytes(32).toString("hex"),
          machine.controllerId,
          systemId,
          machine.hardwareUuid,
          machine.diskSerial,
        ],
      ),
      /maas_identity/,
    );
  }
  const { submit, host, pool, owner } = await plannedHost(t, machine);
  await assert.rejects(submit());
  assert.equal(host.operation, undefined);
  assert.equal((await pool.policy()).pending, 1);
  await owner.cancel();
});

test("existing host inventory accepts only literal loopback manager tunnels", async () => {
  const pool = await provisioningFixture(0);
  for (const endpoint of [
    "https://example.invalid/api/v1",
    "http://127.0.0.1:8080/api/v1/other",
    "http://127.0.0.1:65536/api/v1",
    "http://127.0.0.1:8080/api/v1?target=other",
  ]) {
    await assert.rejects(
      db.query(
        `INSERT INTO "ExistingHosts" ("hostId","poolId","bundleDigest","nodeId",name,"publicKey",endpoint,template)
       VALUES ($1,$2,repeat('3',64),gen_random_uuid(),'Oak',$3,$4,'existing-linux-v1')`,
        [
          pool.candidates[0],
          pool.edit.id,
          randomBytes(32).toString("hex"),
          endpoint,
        ],
      ),
      /host_endpoint/,
    );
  }
});

test("existing host provisioning cannot fall back to console database authority", async (t) => {
  const { owner, host, submit, pool } = await plannedHost(t);
  delete process.env.PROVISIONER_DATABASE_URL;
  await assert.rejects(submit());
  assert.equal(host.operation, undefined);
  assert.equal((await pool.policy()).pending, 1);
  await owner.cancel();
});

test("existing host contenders keep one paid hold through a lost preparation reply and authenticated enrollment", async (t) => {
  const { pool, host, plan, submit, input, owner, nodes } =
    await plannedHost(t);
  host.losePrepare = true;
  const attempts = await Promise.allSettled([submit(), submit(), submit()]);
  assert.equal(
    attempts.filter((item) => item.status === "fulfilled").length,
    1,
  );
  assert.equal(host.operation, plan.id);
  assert.deepEqual(await nodes(), []);
  assert.equal((await pool.policy()).uncertain, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  pool.restart([{ ...plan, state: "uncertain" }]);
  await assert.rejects(submit());
  await submit({ ...input, attempt: 1, action: "reconcile" });
  assert.equal(host.duplicate, false);
  assert.equal((await nodes()).length, 1);
  assert.equal((await nodes())[0]?.status, "Preflight passed");
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.equal((await pool.policy()).heldPaise, 1250);
  assert.equal((await pool.policy()).uncertain, 0);
  await pool.retry();
  assert.equal((await owner.read())?.state, "reserved");
  await owner.cancel();
});

test("existing host recovery takes over an expired claim without enrolling twice", async (t) => {
  const { host, pool, plan, submit, input, nodes, owner } =
    await plannedHost(t);
  const retry = { ...input, attempt: 1, action: "reconcile" as const };
  let resume!: () => void;
  host.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });

  // The host has prepared its identity but the first worker has no reply.
  const adding = submit();
  try {
    for (let i = 0; i < 250 && !host.operation; i++) {
      await delay(20);
    }
    assert.equal(host.operation, plan.id);
    await assert.rejects(submit(retry));
    assert.deepEqual(await nodes(), []);

    await db.query(
      `UPDATE "ProvisioningOperations"
       SET "checkingAt" = clock_timestamp() - interval '61 seconds'
       WHERE id = $1`,
      [plan.id],
    );
    await submit(retry);
    assert.equal((await nodes()).length, 1);
  } finally {
    resume();
  }

  await assert.rejects(adding);
  await assert.rejects(submit(retry));
  assert.equal(host.duplicate, false);
  assert.equal((await nodes()).length, 1);
  const policy = await pool.policy();
  assert.equal(policy.existingHosts[0]?.state, "enrolled");
  assert.equal(policy.heldNodes, 1);
  assert.equal(policy.heldPaise, 1250);
  await owner.cancel();
});

test("existing host ownership and the accepted operation cannot be redirected or withdrawn", async (t) => {
  const { host, plan, pool, submit, owner } = await plannedHost(t);
  await assert.rejects(
    db.query(
      `UPDATE "ExistingHosts" SET "nodeId"=gen_random_uuid() WHERE "hostId"=$1`,
      [plan.hostId],
    ),
    /immutable/,
  );
  await assert.rejects(
    db.query(
      `INSERT INTO "WorkloadNodes" ("hostId","ownerId",name,"publicKey","bundleDigest")
      VALUES ($1,'foreign','Other',$2,$3)`,
      [plan.hostId, host.node.publicKey, plan.bundleDigest],
    ),
    /reserved/,
  );
  host.losePrepare = true;
  await submit();
  await assert.rejects(
    db.query(
      `UPDATE "ProvisioningOperations" SET state='pending' WHERE id=$1`,
      [plan.id],
    ),
    /immutable/,
  );
  await owner.cancel();
  await pool.save({ ...pool.edit, revision: 1, enabled: false });
  assert.equal((await pool.policy()).heldNodes, 1);
});

test("existing host approval withdrawn during preparation fences the reply but permits scoped cleanup", async (t) => {
  const { host, pool, submit, input, nodes, owner } = await plannedHost(t);
  let resume!: () => void;
  host.pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const adding = submit();
  try {
    for (let i = 0; i < 100 && !host.operation; i++) await delay(20);
    assert.ok(host.operation);
    await owner.cancel();
    await pool.save({ ...pool.edit, revision: 1, enabled: false });
  } finally {
    resume();
  }
  await assert.rejects(adding);
  assert.deepEqual(await nodes(), []);
  const current = { ...input, revision: 2, attempt: 1 };
  await assert.rejects(submit({ ...current, action: "reconcile" }));
  await submit({ ...current, action: "cleanup" });
  assert.equal(host.cleaned, true);
  const summary = await pool.policy();
  assert.equal(summary.existingHosts[0]?.state, "cleaned");
  assert.equal(summary.heldPaise, 1250);
  assert.equal(summary.heldNodes, 1);
});

test("existing host approval cannot outlive evidence, funding, the private route or demand", async (t) => {
  const { pool, host, owner, submit, input, nodes } = await plannedHost(t);
  const profile = pool.evidence.profiles.find(
    (item) => item.measurements.hostId === host.approval.hostId,
  )!;
  profile.status = "UNTESTED";
  await assert.rejects(submit());
  profile.status = "VALIDATED";

  process.env.WORKLOAD_NODE_CONNECTIONS = JSON.stringify([
    { ...host.route, baseUrl: "http://127.0.0.1:1/api/v1" },
  ]);
  await assert.rejects(submit());
  process.env.WORKLOAD_NODE_CONNECTIONS = JSON.stringify([host.route]);
  await pool.save({ ...pool.edit, revision: 1 });
  await assert.rejects(submit());
  const updated = { ...input, revision: 2 };
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-1 WHERE "ownerId"=$1`,
    [owner.ownerId],
  );
  await assert.rejects(submit(updated));
  assert.equal((await pool.policy()).pending, 1);
  await owner.cancel();
  await assert.rejects(submit(updated));
  assert.equal(host.operation, undefined);
  assert.deepEqual(await nodes(), []);
  assert.equal((await pool.policy()).heldNodes, 0);
});

test("provisioning holds at most four independent machines across workers and replays", async () => {
  const pool = await provisioningFixture();
  const owners = [];
  for (let index = 0; index < 6; index++) {
    owners.push(await pool.service(randomUUID()));
  }
  const first = owners[0]!;
  assert.equal((await first.start()).state, "waiting");
  assert.deepEqual(await pool.plans(), []);
  // The budget could cover all six machines. Only the node limit binds.
  await pool.save({ ...pool.edit, budgetPaise: 7500 });
  await Promise.all([
    pool.retry(),
    pool.retry(),
    ...owners.map((item) => item.start()),
  ]);
  const planned = await pool.plans();
  assert.equal(planned.length, 4);
  assert.equal(new Set(planned.map((item) => item.hostId)).size, 4);
  for (const item of planned) {
    assert.ok(pool.candidates.includes(item.hostId));
    assert.equal(item.costPaise, 1250);
    assert.equal(item.revision, 1);
    assert.equal(item.state, "pending");
  }
  await Promise.all([
    pool.retry(),
    pool.retry(),
    ...owners.map((item) => item.start()),
  ]);
  assert.deepEqual(await pool.plans(), planned);
  assert.equal((await pool.policy()).heldPaise, 5000);
  for (const item of owners) {
    assert.equal((await item.read())?.state, "waiting");
    await item.cancel();
  }
});

test("competing owners stay within the pool budget after cancellation and retries", async () => {
  const pool = await provisioningFixture(1250);
  const owners = [];
  for (let index = 0; index < 3; index++) {
    owners.push(await pool.service(randomUUID()));
  }

  // Four slots are available, but the second machine is one paise over budget.
  await pool.save({ ...pool.edit, budgetPaise: 2499 });
  const requests = await Promise.all(owners.map((owner) => owner.start()));
  const winners = owners.filter((_, index) => requests[index]?.capacityPlanned);
  assert.equal(winners.length, 1);
  const [original] = await pool.plans();
  assert.ok(original);
  assert.equal((await pool.policy()).heldPaise, 1250);

  await winners[0]!.cancel();
  assert.equal((await pool.policy()).heldPaise, 0);
  await Promise.all([pool.retry(), pool.retry()]);
  const replacement = await pool.plans();
  assert.equal(replacement.length, 1);
  assert.notEqual(replacement[0]?.id, original.id);
  assert.equal((await pool.policy()).heldPaise, 1250);

  await pool.save({ ...pool.edit, revision: 1, budgetPaise: 2500 });
  await Promise.all([pool.retry(), pool.retry()]);
  assert.equal((await pool.plans()).length, 2);
  assert.equal((await pool.policy()).heldPaise, 2500);
  for (const owner of owners) {
    if (owner !== winners[0]) await owner.cancel();
  }
});

test("provisioning keeps uncertain costs across cancellation, policy changes and restart", async () => {
  const pool = await provisioningFixture();
  const one = await pool.service(randomUUID());
  const two = await pool.service(randomUUID());
  const three = await pool.service(randomUUID());
  await pool.save({ ...pool.edit, costApproved: false });
  await one.start();
  assert.deepEqual(await pool.plans(), []);
  await pool.save({ ...pool.edit, revision: 1, budgetPaise: 0 });
  await pool.retry();
  assert.deepEqual(await pool.plans(), []);
  const policy = { ...pool.edit, budgetPaise: 2499 };
  await pool.save({ ...policy, revision: 2 });
  await pool.retry();
  const [plan] = await pool.plans();
  assert.ok(plan);
  // Simulate a future adapter losing a reply after taking authority.
  await db.query(
    `UPDATE "ProvisioningOperations" SET state='uncertain' WHERE id=$1`,
    [plan.id],
  );
  await one.cancel();
  await pool.save({ ...policy, revision: 3, enabled: false });
  await assert.rejects(
    pool.save({ ...policy, revision: 4, budgetPaise: 1249 }),
  );
  await pool.save({ ...policy, revision: 4 });
  await Promise.all([two.start(), three.start()]);
  assert.deepEqual(await pool.plans(), [{ ...plan, state: "uncertain" }]);
  assert.equal((await pool.policy()).uncertain, 1);
  await pool.save({ ...policy, revision: 5, budgetPaise: 2500 });
  await Promise.all([pool.retry(), pool.retry()]);
  const held = await pool.plans();
  assert.equal(held.length, 2);
  pool.restart(held);
  assert.deepEqual(await pool.plans(), held);
  await assert.rejects(pool.save({ ...pool.edit, revision: 6, maxNodes: 1 }));
  await two.cancel();
  await three.cancel();
  assert.deepEqual(await pool.plans(), [{ ...plan, state: "uncertain" }]);
});

test("provisioning stops offering a quarantined machine and expires the original demand", async () => {
  const pool = await provisioningFixture(0);
  await pool.save({ ...pool.edit, budgetPaise: 0, costApproved: false });
  const owner = await pool.service(randomUUID());
  const request = await owner.start();
  assert.equal(request.state, "waiting");
  const [planned] = await pool.plans();
  assert.ok(planned);
  await db.query(
    `UPDATE "PoolMachines" SET quarantined=true WHERE "poolId"=$1`,
    [pool.edit.id],
  );
  assert.deepEqual(await pool.plans(), []);
  await pool.retry();
  assert.equal((await pool.policy()).heldNodes, 0);
  assert.equal((await owner.read())?.capacityPlanned, false);
  await db.query(
    `UPDATE "PoolMachines" SET quarantined=false WHERE "poolId"=$1`,
    [pool.edit.id],
  );
  await pool.retry();
  assert.equal((await pool.plans()).length, 1);
  assert.deepEqual((await owner.read())?.deadline, request.deadline);
  await db.query(
    `UPDATE "ResourceStarts" SET deadline=now()-interval '1 second' WHERE "requestId"=$1`,
    [owner.input.requestId],
  );
  assert.deepEqual(await pool.plans(), []);
  await pool.retry();
  assert.equal((await pool.policy()).heldNodes, 0);
  assert.equal((await owner.read())?.state, "expired");
});

test("provisioning rechecks the exact machine evidence and funded window before serving a retry", async () => {
  const pool = await provisioningFixture();
  const owner = await pool.service(randomUUID());
  await pool.save(pool.edit);
  const start = await owner.start();
  assert.equal(start.capacityPlanned, true);
  assert.deepEqual(await owner.read(), start);
  assert.deepEqual(await owner.start(), start);
  const [original] = await pool.plans();
  assert.ok(original);
  for (const profile of pool.evidence.profiles) {
    if (profile.measurements.hostId === original.hostId)
      profile.measurements.bundleDigest = "b".repeat(64);
  }
  await pool.retry();
  const replacement = await pool.plans();
  assert.equal(replacement.length, 1);
  assert.notEqual(replacement[0]?.hostId, original.hostId);
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-1 WHERE "ownerId"=$1`,
    [owner.ownerId],
  );
  await pool.retry();
  assert.equal((await owner.read())?.reason, "allowance");
  assert.deepEqual(await pool.plans(), []);
  await owner.cancel();
});

test("provisioning pins operator and price and counts an existing node before planning", async () => {
  const pool = await provisioningFixture();
  await db.query(
    `INSERT INTO "PoolMachines" ("poolId","hostId","bundleDigest",quarantined)
     VALUES ($1,$2,repeat('3',64),false)`,
    [pool.edit.id, pool.scope.hostId],
  );
  await pool.save({ ...pool.edit, maxNodes: 1 });
  const owner = await pool.service(randomUUID());
  assert.equal((await owner.start()).state, "waiting");
  assert.equal((await pool.policy()).heldNodes, 1);
  assert.deepEqual(await pool.plans(), []);
  await assert.rejects(
    db.query(`UPDATE "ProvisioningPools" SET "costPaise"=1260 WHERE id=$1`, [
      pool.edit.id,
    ]),
    /immutable/,
  );
  await assert.rejects(
    db.query(
      `UPDATE "ProvisioningPools" SET "operatorId"='other' WHERE id=$1`,
      [pool.edit.id],
    ),
    /immutable/,
  );
  await pool.save({ ...pool.edit, maxNodes: 2, revision: 1 });
  await pool.retry();
  assert.equal((await pool.plans()).length, 1);
  assert.equal((await pool.policy()).heldNodes, 2);
  await owner.cancel();
});

test("verified compute extensions retain their terms across configuration changes and duplicate delivery", async () => {
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputePurchase, CarryForwardMonths } =
    await import("../src/services/compute-purchases");
  const ownerId = randomUUID();
  const read = () => Effect.runPromise(accountPlan(ownerId));
  const { monthStart, resetsAt } = await read();
  const purchase = {
    ownerId,
    monthStart,
    purchaseId: randomUUID(),
    cuHours: 100,
  };
  const apply = () => Effect.runPromise(applyVerifiedComputePurchase(purchase));
  await Promise.all([apply(), apply()]);
  const first = await read();
  assert.equal(first.balance.availableMilliCuMs, 1_080_000_000_000);
  assert.equal(first.extensions.length, 1);
  assert.equal(first.extensions[0]?.expiresAt, resetsAt);
  assert.equal(first.extensions[0]?.carryForwardMonths, 0);

  const changed = (input: typeof purchase) =>
    Effect.runPromise(
      applyVerifiedComputePurchase(input).pipe(
        Effect.provideService(CarryForwardMonths, 1),
      ),
    );
  await changed(purchase);
  assert.deepEqual(await read(), first);
  await changed({ ...purchase, purchaseId: randomUUID(), cuHours: 500 });
  const mixed = await read();
  assert.equal(mixed.balance.availableMilliCuMs, 2_880_000_000_000);
  assert.deepEqual(mixed.extensions[0], first.extensions[0]);
  const end = new Date(resetsAt);
  end.setUTCMonth(end.getUTCMonth() + 1);
  assert.equal(mixed.extensions[1]?.expiresAt, end.toISOString());
  assert.equal(mixed.extensions[1]?.carryForwardMonths, 1);

  const other = randomUUID();
  await assert.rejects(changed({ ...purchase, ownerId: other }));
  await assert.rejects(changed({ ...purchase, cuHours: 500 }));
  await assert.rejects(
    changed({ ...purchase, purchaseId: randomUUID(), cuHours: 1 }),
  );
  await assert.rejects(
    changed({
      ...purchase,
      purchaseId: randomUUID(),
      monthStart: "2000-01-01",
    }),
  );
  assert.deepEqual(
    (await Effect.runPromise(accountPlan(other))).extensions,
    [],
  );
  assert.deepEqual(await read(), mixed);
});

test("concurrent projects can reserve the last purchased minute only once", async () => {
  const { service, refresh, run } = await fixture();
  await refresh({ cpuMillicores: 12000 });
  const ownerId = randomUUID();
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputePurchase } =
    await import("../src/services/compute-purchases");
  const read = () => run(accountPlan(ownerId));
  const { monthStart } = await read();
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [ownerId],
  );
  await run(
    applyVerifiedComputePurchase({
      ownerId,
      monthStart,
      purchaseId: randomUUID(),
      cuHours: 100,
    }),
  );
  await db.query(
    'UPDATE "ComputeExtensions" SET "spentMilliCuMs"="grantedMilliCuMs"-60000000 WHERE "ownerId"=$1',
    [ownerId],
  );
  const apps = [await service(ownerId), await service(ownerId)];
  const results = await Promise.all(apps.map((app) => app.start()));
  assert.deepEqual(results.map((row) => row.state).sort(), [
    "reserved",
    "waiting",
  ]);
  assert.equal(
    results.find((row) => row.state === "waiting")?.reason,
    "allowance",
  );
  const held = await read();
  assert.equal(held.exhausted, false);
  assert.deepEqual(held.balance, {
    availableMilliCuMs: 0,
    reservedMilliCuMs: 60_000_000,
  });
  await apps[results.findIndex((row) => row.state === "reserved")]!.cancel();
  assert.equal((await read()).balance.availableMilliCuMs, 60_000_000);
});

test("concurrent projects reserve the last allowance once before either worker issues a start", async () => {
  const { service, retry, refresh, run } = await fixture();
  await refresh({ cpuMillicores: 12000 });
  const owner = randomUUID();
  const { accountPlan } = await import("../src/services/account");
  await run(accountPlan(owner));
  // Enough hardware for both checks, but only 120 seconds at 0.5 CU.
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-60000000
     WHERE "ownerId"=$1`,
    [owner],
  );
  const apps = [await service(owner), await service(owner)];
  const results = await Promise.all(apps.map((app) => app.start()));
  assert.deepEqual(results.map((item) => item.state).sort(), [
    "reserved",
    "waiting",
  ]);
  const winner = apps[results.findIndex((item) => item.state === "reserved")]!;
  const waiting = apps.find((app) => app !== winner)!;
  assert.equal((await waiting.read())?.reason, "allowance");
  await Promise.all([winner.start(), waiting.start(), retry()]);
  assert.equal((await waiting.read())?.state, "waiting");
  await winner.cancel();
  await Promise.all([retry(), retry()]);
  assert.equal((await waiting.read())?.state, "reserved");
  assert.equal(
    (await run(accountPlan(owner))).usage.usedMilliCuMs,
    719_940_000_000,
  );
});

test("one owner racing tasks in different projects shares one Free slot and a single allowance", async () => {
  const { service, retry } = await fixture();
  const owner = randomUUID();
  const tasks = [await service(owner, "job"), await service(owner, "job")];
  const results = await Promise.all(tasks.map((task) => task.start()));
  assert.deepEqual(results.map((result) => result.state).sort(), [
    "reserved",
    "waiting",
  ]);
  const held = tasks[results.findIndex((item) => item.state === "reserved")]!;
  const waiting = tasks[results.findIndex((item) => item.state === "waiting")]!;
  assert.equal((await waiting.read())?.reason, "account");
  await held.cancel();
  await retry();
  assert.equal((await waiting.read())?.state, "reserved");
  const { rows } = await db.query(
    `SELECT "includedMilliCuMs","usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1`,
    [owner],
  );
  assert.deepEqual(rows, [
    { includedMilliCuMs: "720000000000", usedMilliCuMs: "0" },
  ]);
});

test("one PostgreSQL writer cannot pool memory across two smaller hosts", async () => {
  const first = await fixture();
  const second = await fixture();
  // Each host has only 3.5 GB available, of which the Free pool gets
  // half. A single minimum writer needs 1 GB plus the sandbox floor.
  await first.refresh({ memoryAvailableBytes: 3_500_000_000 });
  await second.refresh({ memoryAvailableBytes: 3_500_000_000 });
  first.evidence.profiles.push(...second.evidence.profiles);
  const pg = await first.service(randomUUID(), "database");
  assert.equal((await pg.start()).reason, "host");
  await second.refresh({ memoryAvailableBytes: 6_000_000_000 });
  await first.retry();
  assert.equal((await pg.read())?.state, "reserved");
});

test("one owner keeps a single Free task slot across two eligible nodes", async () => {
  const first = await fixture();
  const second = await fixture();
  first.evidence.profiles.push(...second.evidence.profiles);
  const owner = randomUUID();
  const a = await first.service(owner, "job");
  const b = await first.service(owner, "job");
  const results = await Promise.all([a.start(), b.start()]);
  assert.deepEqual(results.map((item) => item.state).sort(), [
    "reserved",
    "waiting",
  ]);
  assert.equal(
    results.find((item) => item.state === "waiting")?.reason,
    "account",
  );
});

test("three owners race for two private nodes without pooling their remaining capacity", async () => {
  const first = await fixture();
  const second = await fixture();
  await first.refresh({ cpuMillicores: 3000 });
  await second.refresh({ cpuMillicores: 3000 });
  first.evidence.profiles.push(...second.evidence.profiles);

  // The Free pool on each node has 1,000m. A sandbox needs 750m.
  const apps = [
    await first.service(randomUUID()),
    await first.service(randomUUID()),
    await first.service(randomUUID()),
  ];
  const results = await Promise.all(apps.map((app) => app.start()));
  assert.deepEqual(results.map((result) => result.state).sort(), [
    "reserved",
    "reserved",
    "waiting",
  ]);
  const waiting = apps[results.findIndex((item) => item.state === "waiting")]!;
  assert.equal((await waiting.read())?.reason, "host");
  const held = apps[results.findIndex((item) => item.state === "reserved")]!;
  await held.cancel();
  await first.retry();
  assert.equal((await waiting.read())?.state, "reserved");
});

test("racing owners fit one measured sandbox including simultaneous image and system space, and replay once", async () => {
  const { service, refresh, evidence, retry, scope } = await fixture();
  const profile = evidence.profiles.find(
    (item) => item.profileId === "pg-0.25",
  )!;
  Object.assign(profile.measurements.p99, {
    cpuMillicores: 301,
    memoryBytes: 1_200_000_001,
    filesystemBytes: 80_000_001,
    protectedBytes: 2_000_000_001,
    imageBytes: 800_000_000,
    platformDiskBytes: 16_000_000_000,
  });
  // One 1 GB DB needs 2 GB unpacked, 1 GB archive, 1 GB image overhead,
  // 100,000,002 B metadata and 2,500,000,002 B protected storage.
  await refresh({ diskAvailableBytes: 35_200_000_007 });
  const owners = [
    await service(randomUUID(), "database"),
    await service(randomUUID(), "database"),
  ];
  const results = await Promise.all(owners.map((owner) => owner.start()));
  assert.deepEqual(results.map((result) => result.state).sort(), [
    "reserved",
    "waiting",
  ]);
  const winner =
    owners[results.findIndex((item) => item.state === "reserved")]!;
  const loser = owners.find((item) => item !== winner)!;
  assert.deepEqual(await winner.start(), await winner.read());
  assert.equal((await loser.read())?.reason, "host");
  const { rows } = await db.query(
    `SELECT allocation FROM "ResourceStarts" WHERE "nodeId"=$1 AND state='reserved'`,
    [scope.nodeId],
  );
  assert.deepEqual(rows, [
    {
      allocation: {
        cpuMillicores: 627,
        memoryBytes: 2_500_000_002,
        dataBytes: 1_000_000_000,
        scratchBytes: 0,
        imageBytes: 4_000_000_000,
        cacheBytes: 2_000_000_000,
        filesystemBytes: 100_000_002,
        protectedBytes: 2_500_000_002,
      },
    },
  ]);
  await winner.cancel();
  await retry();
  assert.equal((await loser.read())?.state, "reserved");
  assert.equal((await winner.start()).state, "released");
});

test("a blocked start rechecks signed evidence, remaining CU-hours and the original deadline", async () => {
  const { scope, run, service, refresh, retry } = await fixture();
  const owner = randomUUID();
  const customer = await service(owner);
  await db.query("begin");
  try {
    await db.query(`SELECT id FROM "WorkloadNodes" WHERE id=$1 FOR UPDATE`, [
      scope.nodeId,
    ]);
    const pending = customer.start();
    // Observe actual contention before changing the durable authority.
    for (let index = 0; index < 100; index++) {
      const blocked = await db.query(
        `SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
      );
      if (blocked.rowCount) break;
      assert.ok(index < 99, "start did not reach the locked node");
      await db.query("select pg_sleep(0.01)");
    }
    await db.query(
      `UPDATE "WorkloadNodes" SET "startedAt"=now()-interval '3 minutes',
      "finishedAt"=now()-interval '3 minutes' WHERE id=$1`,
      [scope.nodeId],
    );
    await db.query("commit");
    const result = await pending;
    assert.equal(result.state, "waiting");
    await refresh({ kvm: false });
    await retry();
    assert.deepEqual(await customer.read(), result);
    await refresh({ kvm: true });
    await db.query(
      `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
      [owner],
    );
    await retry();
    assert.equal((await customer.read())?.reason, "allowance");
    const another = await service(randomUUID());
    assert.equal((await another.start()).state, "reserved");
    await db.query(
      `UPDATE "WorkloadNodes" SET "revokedAt"=clock_timestamp() WHERE id=$1`,
      [scope.nodeId],
    );
    assert.equal((await another.read())?.state, "reserved");
    await assert.rejects(run(requestStart(owner, another.input)), {
      _tag: "ProjectUnavailable",
    });
    const fresh = await service(randomUUID());
    assert.equal((await fresh.start()).state, "waiting");
    await fresh.cancel();
    const { reconcileExecutions } =
      await import("../src/services/bounded-executions");
    await run(reconcileExecutions("cleanupOnly"));
    assert.equal((await another.read())?.state, "waiting");
    await another.cancel();
  } finally {
    await db.query("rollback");
  }
});

test("a locked expired request cannot block another owner's reservation", async () => {
  const { service, refresh, retry } = await fixture();
  const expired = await service(randomUUID());
  const ready = await service(randomUUID());
  await refresh({ storage: false });
  assert.equal((await expired.start()).state, "waiting");
  assert.equal((await ready.start()).state, "waiting");
  await db.query(
    `UPDATE "ResourceStarts" SET deadline = now() - interval '1 second'
     WHERE "ownerId" = $1`,
    [expired.ownerId],
  );
  await refresh({ storage: true });

  await db.query("BEGIN");
  let sweep: Promise<void> | undefined;
  try {
    await db.query(
      'SELECT "requestId" FROM "ResourceStarts" WHERE "ownerId" = $1 FOR UPDATE',
      [expired.ownerId],
    );
    sweep = retry();
    await Promise.race([sweep, delay(2000, undefined, { ref: false })]);
    assert.equal((await ready.read())?.state, "reserved");
    assert.equal((await expired.read())?.state, "expired");
  } finally {
    await db.query("ROLLBACK");
    await sweep;
  }
  await retry();
  assert.equal((await expired.start()).state, "expired");
});

test("a replay cannot resize, supersede, cancel or release another start, including one awaiting recovery", async () => {
  const { run, service } = await fixture();
  const customer = await service(randomUUID());
  const first = await customer.start();
  await assert.rejects(
    run(requestStart(customer.ownerId, { ...customer.input, storageBytes: 1 })),
    { _tag: "SizeUnavailable" },
  );
  await assert.rejects(run(saveHardware(customer.ownerId, customer.input)), {
    _tag: "StartInProgress",
  });
  await assert.rejects(
    run(
      requestStart(customer.ownerId, {
        ...customer.input,
        requestId: randomUUID(),
      }),
    ),
    { _tag: "StartInProgress" },
  );
  await customer.cancel();
  const second = await run(
    requestStart(customer.ownerId, {
      ...customer.input,
      requestId: randomUUID(),
    }),
  );
  assert.equal((await customer.cancel()).state, "released");
  assert.deepEqual(await customer.read(), second);
  assert.notEqual(second.requestId, first.requestId);
  await db.query(
    `UPDATE "ResourceStarts" SET state='recovery' WHERE "requestId"=$1`,
    [second.requestId],
  );
  const result = await run(
    cancelStart(customer.ownerId, {
      ...customer.target,
      requestId: second.requestId,
    }),
  );
  assert.equal(result.state, "recovery");
  const other = await service(randomUUID());
  await assert.rejects(
    run(
      cancelStart(other.ownerId, {
        ...customer.target,
        requestId: second.requestId,
      }),
    ),
    { _tag: "ProjectUnavailable" },
  );
  assert.equal(await run(startStatus(other.ownerId, customer.target)), null);
});

test("a verified build competes with bounded database maintenance and tasks without billing platform work", async () => {
  const { service, run, evidence, refresh, retry } = await fixture();
  const owner = randomUUID();
  const app = await service(owner);
  const database = await service(owner, "database");
  const task = await service(owner, "job");
  const other = await service(randomUUID(), "database");
  const baseline = evidence.profiles[0]!;
  evidence.profiles.push(
    {
      ...baseline,
      workload: "build",
      profileId: "build-free",
      cpuMillicores: 1000,
      memoryBytes: 2_000_000_000,
      storageBytes: 2_000_000_000,
      passed: ["P02", "P03", "P05"],
    },
    {
      ...baseline,
      workload: "maintenance",
      profileId: "maintenance",
      cpuMillicores: 500,
      memoryBytes: 500_000_000,
      storageBytes: 1_000_000_000,
    },
  );
  const { reservePlatformWork } =
    await import("../src/services/resource-starts");
  const job = (resource: typeof app, kind: "maintenance" | "build") =>
    run(
      reservePlatformWork(
        resource.ownerId,
        { ...resource.target, requestId: randomUUID() },
        kind,
      ),
    );
  // 3 cores after platform work. Two 750m maintenance guests would
  // leave too little space for a 1250m build plus a 750m task.
  await refresh({ cpuMillicores: 4000 });
  assert.equal((await job(database, "maintenance")).state, "reserved");
  assert.equal((await job(other, "maintenance")).state, "reserved");
  assert.equal((await job(app, "build")).state, "reserved");
  assert.equal((await task.start()).state, "waiting");
  const { rows } = await db.query(
    `SELECT workload, allocation->>'scratchBytes' AS scratch
    FROM "ResourceStarts" WHERE "ownerId"=$1 AND state='reserved' ORDER BY workload`,
    [owner],
  );
  assert.deepEqual(rows, [
    { workload: "build", scratch: "2000000000" },
    { workload: "maintenance", scratch: "1000000000" },
  ]);
  await refresh({ cpuMillicores: 6000 });
  await retry();
  assert.equal((await task.read())?.state, "reserved");
});

test("retained volumes outlive retirement, and infrastructure and cached images compete with new work", async () => {
  const { scope, service, retry, refresh } = await fixture();
  const owner = randomUUID();
  const first = await service(owner, "database");
  await first.start();
  const { deactivateProject } =
    await import("@repo/database/access-layer/project-retirement.dal");
  await Effect.runPromise(deactivateProject(first.target.projectId, owner));
  const { rows } = await db.query(
    `SELECT state FROM "ResourceStarts" WHERE "ownerId"=$1`,
    [owner],
  );
  assert.deepEqual(rows, [{ state: "released" }]);
  await db.query(
    `INSERT INTO "NodeOccupancy"
    ("nodeId","ownerId","freePool","dataBytes","systemBytes")
    VALUES ($1,$2,true,1000000000,2214592512)`,
    [scope.nodeId, owner],
  );
  const dbService = await service(owner, "database");
  await assert.rejects(service(owner, "database"), { _tag: "StorageLimit" });
  await db.query(
    `INSERT INTO "NodeOccupancy"
    ("nodeId","cpuMillicores","memoryBytes","cacheBytes") VALUES ($1,6100,15000000000,18000000001)`,
    [scope.nodeId],
  );
  assert.equal((await dbService.start()).state, "waiting");
  await refresh({
    cpuMillicores: 16000,
    memoryBytes: 40000000000,
    memoryAvailableBytes: 39000000000,
  });
  await retry();
  assert.equal((await dbService.read())?.state, "waiting");
  await db.query(
    `UPDATE "NodeOccupancy" SET "cacheBytes"=18000000000 WHERE "nodeId"=$1 AND "ownerId" IS NULL`,
    [scope.nodeId],
  );
  await retry();
  assert.equal((await dbService.read())?.state, "reserved");
});

test("failed commits and damaged reservation records cannot create or hide capacity", async () => {
  const { service, scope } = await fixture();
  const first = await service(randomUUID());
  await db.query(`CREATE FUNCTION fail_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER fail_reservation AFTER UPDATE ON "ResourceStarts"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='reserved')
    EXECUTE FUNCTION fail_reservation()`);
  try {
    await assert.rejects(first.start(), { _tag: "DefinitionUnavailable" });
    assert.equal(await first.read(), null);
  } finally {
    await db.query(`DROP TRIGGER fail_reservation ON "ResourceStarts"`);
  }
  const [original, replay] = await Promise.all([first.start(), first.start()]);
  assert.equal(original.state, "reserved");
  assert.deepEqual(original, replay);
  await db.query(
    `UPDATE "ResourceStarts" SET allocation=allocation-'cpuMillicores' WHERE "nodeId"=$1`,
    [scope.nodeId],
  );
  const second = await service(randomUUID());
  await assert.rejects(second.start(), { _tag: "DefinitionUnavailable" });
  assert.equal(await second.read(), null);
});

test("mixed workloads keep the larger measured platform reserve once, including at the exact CPU boundary", async () => {
  const { service, evidence, refresh, retry } = await fixture();
  const app = await service(randomUUID());
  const task = await service(randomUUID(), "job");
  // This approved bundle needs 2,000m for the platform. Free can use half
  // of the remainder. A one-millicore shortfall must prevent the second hold.
  evidence.profiles[0]!.measurements.p99.platformCpuMillicores = 1600;
  await refresh({ cpuMillicores: 4999 });
  assert.equal((await app.start()).state, "reserved");
  assert.equal((await task.start()).state, "waiting");
  await refresh({ cpuMillicores: 5000 });
  await retry();
  assert.equal((await task.read())?.state, "reserved");
});

test("six Free frontends leave build room but cannot overrun steady or total active CU", async () => {
  const { service, evidence, refresh, run, retry } = await fixture();
  const owner = randomUUID();
  await refresh({
    cpuMillicores: 24000,
    memoryBytes: 64000000000,
    memoryAvailableBytes: 60000000000,
  });
  const apps = [];
  for (let i = 0; i < 7; i++) {
    apps.push(await service(owner));
  }
  const results = await Promise.all(apps.map((app) => app.start()));
  assert.equal(results.filter((item) => item.state === "reserved").length, 6);
  const denied = apps[results.findIndex((item) => item.reason === "account")]!;
  assert.equal((await denied.read())?.state, "waiting");
  evidence.profiles.push({
    ...evidence.profiles[0]!,
    workload: "build",
    profileId: "build-free",
    cpuMillicores: 1000,
    memoryBytes: 2000000000,
    storageBytes: 2000000000,
    passed: ["P02", "P03", "P05"],
  });
  const { reservePlatformWork, releasePlatformWork } =
    await import("../src/services/resource-starts");
  const build = { ...denied.target, requestId: randomUUID() };
  assert.equal(
    (await run(reservePlatformWork(owner, build, "build"))).state,
    "reserved",
  );
  const task = await service(owner, "job");
  assert.equal((await task.start()).reason, "account");
  await run(releasePlatformWork(owner, build, "build"));
  await retry();
  assert.equal((await task.read())?.state, "reserved");
  assert.equal((await denied.read())?.state, "waiting");
  await denied.cancel();
});

test("only one replacement across projects can overlap at the steady CU limit, including an uncertain guest", async () => {
  const { service, retry, refresh, run, scope } = await fixture();
  const owner = randomUUID();
  await refresh({
    cpuMillicores: 24000,
    memoryBytes: 64000000000,
    memoryAvailableBytes: 60000000000,
  });
  const apps = [];
  for (let index = 0; index < 6; index++) {
    const app = await service(owner);
    assert.equal((await app.start()).state, "reserved");
    apps.push(app);
  }
  const { controlRelease } = await import("../src/services/bounded-executions");
  const attempts = [];
  for (const app of apps.slice(0, 2)) {
    const prior = randomUUID();
    const requestId = randomUUID();
    const releaseId = randomUUID();
    const image = "sha256:" + "a".repeat(64);
    await db.query(
      `UPDATE "ResourceStarts" SET state='recovery',release=$1,
      execution=jsonb_build_object('production','serving','state','running','stage','ready',
        'issuedAt',$4::bigint,'leaseExpiresAt',$4::bigint+180000,'expiresAt',$4::bigint+3600000)
      WHERE "ownerId"=$2 AND "requestId"=$3`,
      [{ slot: "a", id: prior, image }, owner, app.input.requestId, Date.now()],
    );
    await db.query(
      `INSERT INTO "ResourceStarts" ("ownerId","requestId","projectId","environmentId","serviceId",
      workload,hardware,state,reason,deadline,plan,release)
      SELECT "ownerId",$1,"projectId","environmentId","serviceId",workload,hardware,'waiting','host',
      deadline,plan,$2 FROM "ResourceStarts" WHERE "ownerId"=$3 AND "requestId"=$4`,
      [
        requestId,
        { slot: "b", id: releaseId, image, replaces: prior },
        owner,
        app.input.requestId,
      ],
    );
    attempts.push({
      app,
      control: {
        ...app.target,
        requestId,
        releaseId,
        build: false,
        action: "stop" as const,
        intent: "replacement" as const,
      },
    });
  }
  // Six serving volumes and one new disk need 1,792,000,000 bytes.
  // A single byte over the remaining allowance blocks both candidates.
  await db.query(
    `INSERT INTO "NodeOccupancy" ("nodeId","ownerId","dataBytes") VALUES ($1,$2,208000001)`,
    [scope.nodeId, owner],
  );
  await retry();
  for (const { app } of attempts) {
    assert.equal((await app.read())?.reason, "storage");
  }
  await db.query(
    `UPDATE "NodeOccupancy" SET "dataBytes"=208000000 WHERE "ownerId"=$1`,
    [owner],
  );
  await Promise.all([retry(), retry()]);
  const states = await Promise.all(attempts.map(({ app }) => app.read()));
  assert.deepEqual(states.map((state) => state?.state).sort(), [
    "reserved",
    "waiting",
  ]);
  const winner =
    attempts[states.findIndex((state) => state?.state === "reserved")]!;
  const other = attempts.find((attempt) => attempt !== winner)!;
  assert.equal((await other.app.read())?.reason, "account");
  await assert.rejects(
    run(controlRelease(owner, { ...winner.control, intent: "service" })),
    { _tag: "ProjectUnavailable" },
  );
  await db.query(
    `UPDATE "ResourceStarts" SET state='recovery',execution='{"state":"unknown","production":"checking"}'
    WHERE "requestId"=$1`,
    [winner.control.requestId],
  );
  await retry();
  assert.equal((await other.app.read())?.state, "waiting");
  await run(controlRelease(owner, other.control));
  assert.equal((await other.app.read())?.requestId, other.app.input.requestId);
  assert.equal((await other.app.read())?.state, "recovery");
});

test("an uncertain resize holds the larger size across projects and cannot fall back to a damaged reservation", async () => {
  const { service, refresh } = await fixture();
  const remote = await fixture();
  const owner = randomUUID();
  const other = randomUUID();
  await db.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Starter'),($2,'Starter')`,
    [owner, other],
  );
  const current = await service(owner);
  assert.equal((await current.start()).state, "reserved");

  // Recover a 0.5 -> 1 CU resize after its stop reply was lost. The two
  // writers never overlap, but the 1,250m commitment must survive a restart.
  await db.query(
    `UPDATE "ResourceStarts" SET state='recovery',
    execution=jsonb_build_object('state','unknown','stopRequested',true,'resizeHold',
      jsonb_build_object('milliCu',1000,'allocation',allocation ||
        '{"cpuMillicores":1250,"memoryBytes":2073741824}'::jsonb))
    WHERE "requestId"=$1`,
    [current.input.requestId],
  );
  await refresh({ cpuMillicores: 2750 });
  const rival = await service(other);
  assert.equal((await rival.start()).reason, "host");
  await rival.cancel();
  await refresh({ cpuMillicores: 8000 });

  // Another node holds 17 steady CU and three 2-CU tasks for this owner.
  // The next 0.5 CU fits the 20 steady CU cap, but exceeds 24 active CU.
  for (const [kind, weight] of [
    ["database", 16000],
    ["frontend", 1000],
    ["job", 2000],
    ["job", 2000],
    ["job", 2000],
  ] as const) {
    const app = await remote.service(owner, kind);
    await db.query(
      `INSERT INTO "ResourceStarts"
      ("ownerId","requestId","projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,"nodeId","nodeRevision",allocation)
      SELECT $1,$2,p.id,p."productionEnvironmentId",$3,$4,
        jsonb_build_object('milliCu',$5::int,'storageBytes',256000000),
        'reserved',now()+interval '1 hour','Starter',$6,1,'{}'::jsonb
      FROM "Projects" p WHERE p.id=$7`,
      [
        owner,
        app.input.requestId,
        app.input.serviceId,
        kind === "job" ? "task-attempt" : kind,
        weight,
        remote.scope.nodeId,
        app.input.projectId,
      ],
    );
  }
  const sibling = await service(owner);
  const competitor = await service(other);
  const [blocked, admitted] = await Promise.all([
    sibling.start(),
    competitor.start(),
  ]);
  assert.equal(blocked.reason, "account");
  assert.equal(admitted.state, "reserved");
  await competitor.cancel();
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution #- '{resizeHold,allocation}'
    WHERE "requestId"=$1`,
    [current.input.requestId],
  );
  const next = await service(other);
  await assert.rejects(next.start(), { _tag: "DefinitionUnavailable" });
  assert.equal(await next.read(), null);
});

test("withdrawing the measurements rejects a waiting start even when its saved size remains valid", async () => {
  const { service, refresh, retry, evidence } = await fixture();
  const app = await service(randomUUID());
  await refresh({ network: false });
  const waiting = await app.start();
  assert.equal(waiting.state, "waiting");

  const profile = evidence.profiles.find(
    (item) =>
      item.workload === "frontend" && item.profileId === app.input.profileId,
  )!;
  const measurements = profile.measurements;
  Object.assign(profile, { measurements: undefined });
  await refresh({ network: true });
  await retry();
  const rejected = await app.read();
  assert.equal(rejected?.state, "rejected");
  assert.equal(rejected?.reason, "size");

  // Restored evidence needs a fresh request from the customer.
  profile.measurements = measurements;
  await retry();
  assert.deepEqual(await app.start(), rejected);
});

test("a queued request loses its size on downgrade and never turns into a smaller reservation", async () => {
  const { service, refresh, run, retry, scope } = await fixture();
  const owner = randomUUID();
  await db.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Starter')`,
    [owner],
  );
  const app = await service(owner);
  const size = {
    ...app.input,
    profileId: "standard-1g",
    storageBytes: 1_000_000_000,
  };
  await run(saveHardware(owner, size));
  await refresh({ storage: false });
  assert.equal((await run(requestStart(owner, size))).state, "waiting");
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    owner,
  ]);
  await refresh({ storage: true });
  await retry();
  assert.equal((await app.read())?.state, "rejected");
  assert.equal((await app.read())?.reason, "size");
  const { rows } = await db.query(
    `SELECT hardware->>'profileId' AS profile FROM "ProjectServices" WHERE id=$1`,
    [size.serviceId],
  );
  assert.deepEqual(rows, [{ profile: "standard-1g" }]);
  const reserved = await db.query(
    `SELECT 1 FROM "ResourceStarts" WHERE "nodeId"=$1`,
    [scope.nodeId],
  );
  assert.equal(reserved.rowCount, 0);
});

test("leaving a persistent storage wait uses the new Free pool even when the saved size stays eligible", async () => {
  const { service, refresh, retry, scope } = await fixture();
  const owner = randomUUID();
  await db.query(
    `INSERT INTO "UserAccounts" ("ownerId",plan) VALUES ($1,'Starter')`,
    [owner],
  );
  const app = await service(owner);
  await db.query(
    `INSERT INTO "NodeOccupancy" ("nodeId","ownerId","dataBytes")
    VALUES ($1,$2,12000000000)`,
    [scope.nodeId, owner],
  );
  assert.equal((await app.start()).reason, "storage");
  await db.query(`UPDATE "UserAccounts" SET plan='Free' WHERE "ownerId"=$1`, [
    owner,
  ]);
  await db.query(`DELETE FROM "NodeOccupancy" WHERE "ownerId"=$1`, [owner]);
  await refresh({ cpuMillicores: 2000 });
  await retry();
  assert.equal((await app.read())?.reason, "host");
  await refresh({ cpuMillicores: 3000 });
  await retry();
  assert.equal((await app.read())?.state, "reserved");
  const { rows } = await db.query(
    `SELECT plan FROM "ResourceStarts" WHERE "nodeId"=$1`,
    [scope.nodeId],
  );
  assert.deepEqual(rows, [{ plan: "Free" }]);
});

test("a missing measurement or tampered receipt cannot substitute for proof, and one missing byte prevents admission", async () => {
  const { service, evidence, scope, refresh, retry } = await fixture();
  const app = await service(randomUUID());
  const sample = evidence.profiles[0]!.measurements;
  sample.samples = 0;
  await assert.rejects(app.start(), { _tag: "SizeUnavailable" });
  assert.equal(await app.read(), null);
  sample.samples = 100;
  await db.query(
    `UPDATE "WorkloadNodes" SET receipt=jsonb_set(receipt,'{signature}',to_jsonb(repeat('A',86)))
    WHERE id=$1`,
    [scope.nodeId],
  );
  assert.equal((await app.start()).state, "waiting");
  // Half the available RAM must cover 256 MB plus the 1 GiB floor.
  await refresh({ memoryAvailableBytes: 2_659_483_647 });
  await retry();
  assert.equal((await app.read())?.state, "waiting");
  await refresh({ memoryAvailableBytes: 2_659_483_648 });
  await retry();
  assert.equal((await app.read())?.state, "reserved");
});

// Some fixtures model a different initial grant, such as a shortened
// month, a prior database version or an already serving image. Include
// its original journal binding.
async function bindFixtureGrant(requestId: string) {
  const { executionIdentity } =
    await import("../src/services/execution-identity");
  const { rows } = await db.query(
    'SELECT * FROM "ResourceStarts" WHERE "requestId"=$1',
    [requestId],
  );
  const [request] = rows;
  assert.ok(request?.execution);
  await db.query(
    `UPDATE "ResourceStarts"
     SET execution=jsonb_set(execution,'{issuedIdentity}',to_jsonb($2::text))
     WHERE "requestId"=$1`,
    [requestId, executionIdentity(request, request.execution)],
  );
}

async function leasedService(t: TestContext) {
  const context = await fixture();
  const { node, run, service, refresh } = context;
  const { checkExecution } = await import("../src/services/bounded-executions");
  await refresh({ cpuMillicores: 3000 });
  const app = await service(randomUUID());
  const transport = {
    send: (command: ExecutionCommand): unknown => node.execute(command),
  };
  const server = createServer(async (req, res) => {
    if (node.challenge(req, res)) return;
    const command = (await json(req)) as ExecutionCommand;
    const receipt = await transport.send(command);
    if (!receipt) return res.destroy();
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(receipt));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const execute = (action: "start" | "inspect" | "stop") =>
    run(checkExecution(app.ownerId, { ...app.input, action }));
  await app.start();
  await execute("start");
  return { ...context, app, transport, execute };
}

test("a changed node assignment cannot redirect an issued stop or release either hold", async (t) => {
  const { executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { app, execute, node, evidence, service, scope, run } =
    await leasedService(t);
  const spare = await fixture();
  await spare.refresh({ cpuMillicores: 3000 });
  evidence.profiles.push(...spare.evidence.profiles);
  await db.query(
    'UPDATE "ResourceStarts" SET "nodeId"=$1 WHERE "requestId"=$2',
    [spare.scope.nodeId, app.input.requestId],
  );
  await assert.rejects(execute("stop"), { _tag: "ProjectUnavailable" });
  assert.equal((await app.read())?.state, "recovery");
  const [conflict] = await run(executionIncidents(scope.ownerId));
  assert.equal(conflict?.reason, "Assignment changed");
  assert.equal(conflict.recoverable, false);
  await assert.rejects(run(recoverExecution(scope.ownerId, conflict)));
  assert.deepEqual(await run(executionIncidents(spare.scope.ownerId)), []);
  assert.equal(node.vms.size, 1);
  const other = await service(randomUUID());
  assert.equal((await other.start()).reason, "host");
  await other.cancel();
  await db.query(
    'UPDATE "ResourceStarts" SET "nodeId"=$1 WHERE "requestId"=$2',
    [scope.nodeId, app.input.requestId],
  );
  await execute("stop");
  assert.equal(node.vms.size, 0);
});

test("a stale disk assignment on the right node cannot release the actual guest", async (t) => {
  const { app, node, scope, run, execute } = await leasedService(t);
  const { executionIncidents } =
    await import("../src/services/bounded-executions");
  const [guest] = node.vms.values();
  assert.ok(guest);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{volumeId}',to_jsonb($2::text))
     WHERE "requestId"=$1`,
    [guest.requestId, randomUUID()],
  );
  await assert.rejects(execute("stop"));
  assert.equal(node.vms.size, 1);
  assert.equal((await app.read())?.state, "recovery");
  assert.equal((await app.read())?.execution?.state, "unavailable");
  const [incident] = await run(executionIncidents(scope.ownerId));
  assert.equal(incident?.reason, "Assignment changed");
  assert.equal(incident.recoverable, false);
});

test("an older node revision cannot certify a stop after its inventory rolls back", async (t) => {
  const { app, node, scope, run, execute } = await leasedService(t);
  const { executionIncidents } =
    await import("../src/services/bounded-executions");
  await db.query('UPDATE "WorkloadNodes" SET revision=0 WHERE id=$1', [
    scope.nodeId,
  ]);
  assert.equal((await app.read())?.execution?.state, "unavailable");
  await assert.rejects(execute("stop"));
  assert.equal(node.vms.size, 1);
  const [incident] = await run(executionIncidents(scope.ownerId));
  assert.equal(incident?.reason, "Assignment changed");
  assert.equal(incident.recoverable, false);
});

test("database status offers inspection only after a pending start finishes or expires", async (t) => {
  const { service, run, transport, refresh } = await leasedService(t);
  const { checkExecution } = await import("../src/services/bounded-executions");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  await refresh({ cpuMillicores: 8000 });
  const owner = randomUUID();
  const pg = await service(owner, "database");
  const act = (action: "start" | "inspect") =>
    run(
      checkExecution(owner, { ...pg.input, action }).pipe(
        Effect.provideService(PostgresAdmission, {
          image: "sha256:" + "8".repeat(64),
        }),
      ),
    );
  await pg.start();
  const waiting = barrier();
  const finish = barrier();
  transport.send = async (command) => {
    if (command.action === "start") {
      waiting.resolve();
      await finish.promise;
    }
    return null;
  };
  const pending = act("start");
  try {
    await Promise.race([waiting.promise, pending]);
    assert.equal((await pg.read())?.execution?.confirming, true);
    await assert.rejects(act("inspect"), { _tag: "ProjectUnavailable" });
    // Simulate the coordinator disappearing before it recorded the result.
    await db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{operationAt}', '0')
       WHERE "requestId"=$1`,
      [pg.input.requestId],
    );
    assert.equal((await pg.read())?.execution?.confirming, false);
    await act("inspect");
  } finally {
    finish.resolve();
    await pending;
  }
  assert.equal((await pg.read())?.execution?.confirming, false);
});

test("a database holds one admitted writer and cannot switch its retained disk after a lost reply", async (t) => {
  const { service, run, node, refresh } = await leasedService(t);
  await refresh({ cpuMillicores: 8000 });
  const owner = randomUUID();
  const pg = await service(owner, "database");
  const { checkExecution } = await import("../src/services/bounded-executions");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const act = (action: "start" | "stop", requestId = pg.input.requestId) =>
    run(
      checkExecution(owner, { ...pg.target, requestId, action }).pipe(
        Effect.provideService(PostgresAdmission, {
          image: "sha256:" + "8".repeat(64),
        }),
      ),
    );
  assert.equal((await pg.start()).state, "reserved");
  await assert.rejects(
    run(checkExecution(owner, { ...pg.input, action: "start" })),
  );
  // A reservation cannot spend more than the shared grant still covers.
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-1 WHERE "ownerId"=$1`,
    [owner],
  );
  await assert.rejects(act("start"), { _tag: "SizeUnavailable" });
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [owner],
  );
  const race = await Promise.allSettled([act("start"), act("start")]);
  assert.equal(
    race.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const first = (await pg.read())?.execution;
  assert.ok(first);
  assert.equal(first.state, "unknown");
  assert.equal(node.vms.get(first.executionId)?.postgres?.version, "18.6");
  await assert.rejects(
    run(requestStart(owner, { ...pg.input, requestId: randomUUID() })),
  );
  await act("stop");
  assert.equal((await pg.read())?.state, "released");
  const elapsed = node.durations.get(first.executionId);
  assert.ok(elapsed);
  const { rows } = await db.query(
    `SELECT "usedMilliCuMs" FROM "MonthlyComputeGrants" WHERE "ownerId"=$1`,
    [owner],
  );
  assert.equal(Number(rows[0].usedMilliCuMs), 250 * elapsed);
  const next = randomUUID();
  assert.equal(
    (await run(requestStart(owner, { ...pg.input, requestId: next }))).state,
    "reserved",
  );
  // A restored receipt for the wrong volume cannot authorize a fresh disk.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{retainedVolumeId}',to_jsonb($2::text))
     WHERE "requestId"=$1`,
    [pg.input.requestId, randomUUID()],
  );
  await assert.rejects(act("start", next), { _tag: "SizeUnavailable" });
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{retainedVolumeId}',to_jsonb($2::text))
     WHERE "requestId"=$1`,
    [pg.input.requestId, first.volumeId],
  );
  // A matching disk ID is insufficient if the stored detach is unsigned.
  const {
    rows: [proof],
  } = await db.query(
    `SELECT execution->'cleanupReceipt' AS receipt FROM "ResourceStarts"
     WHERE "requestId"=$1`,
    [pg.input.requestId],
  );
  const proofFor = (receipt: object) =>
    db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{cleanupReceipt}',$2::jsonb)
     WHERE "requestId"=$1`,
      [pg.input.requestId, receipt],
    );
  await proofFor({ ...proof.receipt, signature: "z".repeat(86) });
  await assert.rejects(act("start", next), { _tag: "SizeUnavailable" });
  await proofFor(proof.receipt);
  await act("start", next);
  const second = (await pg.read())?.execution;
  assert.ok(second);
  assert.notEqual(second.executionId, first.executionId);
  assert.equal(second.volumeId, first.volumeId);
  assert.equal(node.vms.get(second.executionId)?.postgres?.initialize, false);
  await assert.rejects(act("stop"));
});

// The transaction fixture has no SQL broker. Keep its real grants and
// node identities, and seed only the initial readiness observations.
async function observeReadyDatabases(...requests: string[]) {
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution ||
      '{"state":"running","stage":"ready","postgresReady":true,
      "postgresQuota":{"projectBytes":1001390080,"volumeBytes":3150004224}}'::jsonb ||
      jsonb_build_object('heartbeatAt',$2::bigint, 'postgresStorage',jsonb_build_object(
      'pressure','normal','observedAt',$2::bigint))
      WHERE "requestId"=ANY($1::uuid[])`,
    [requests, Date.now()],
  );
}

async function runningDatabase(t: TestContext, paid = false) {
  const { service, run, node, evidence, transport, refresh } =
    await leasedService(t);
  const { checkExecution, resizePostgres } =
    await import("../src/services/bounded-executions");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const image = "sha256:" + "8".repeat(64);
  const admitted = <A, E>(effect: Effect.Effect<A, E>) =>
    run(effect.pipe(Effect.provideService(PostgresAdmission, { image })));
  const base = evidence.profiles.find((p) => p.profileId === "pg-0.25")!;
  const target = {
    ...base,
    profileId: "pg-2",
    cpuMillicores: 2000,
    memoryBytes: 8_000_000_000,
  };
  evidence.profiles.push(target);
  await refresh({
    cpuMillicores: 12000,
    memoryBytes: 40_000_000_000,
    memoryAvailableBytes: 36_000_000_000,
  });
  const owner = randomUUID();
  if (paid) {
    await db.query(
      `INSERT INTO "UserAccounts" ("ownerId",plan,"planExpiresOn")
      VALUES ($1,'Starter',date_trunc('month',now() at time zone 'UTC')+interval '1 month')`,
      [owner],
    );
    evidence.profiles.push({
      ...base,
      profileId: "pg-4",
      cpuMillicores: 4000,
      memoryBytes: 16000000000,
    });
  }
  const pg = await service(owner, "database");
  if (paid) {
    pg.input.profileId = "pg-4";
    await run(saveHardware(owner, pg.input));
  }
  await pg.start();
  await admitted(checkExecution(owner, { ...pg.input, action: "start" }));
  const first = (await pg.read())!;
  const executionId = first.execution!.executionId;
  await observeReadyDatabases(first.requestId);
  const scope = {
    ...pg.target,
    ownerId: owner,
    requestId: first.requestId,
    environmentId: first.environmentId,
    executionId,
  };
  return {
    service,
    node,
    evidence,
    transport,
    admitted,
    image,
    pg,
    owner,
    scope,
    target,
    checkExecution,
    resizePostgres,
  };
}

test("a stale disk cannot obtain the writer's data grant on the same host", async (t) => {
  const { scope, image, node } = await runningDatabase(t);
  const { database } = await import("@repo/database");
  const { writer } = await import("../src/services/postgres");
  const { buildGrant } = await import("@repo/api-sdk/node-execution");
  const { bootId, credentialId, ...command } = node.vms.get(scope.executionId)!;
  assert.ok(bootId && credentialId);
  const watch = buildGrant(command);
  const access = () =>
    database.transaction((tx) => writer(tx, scope, image, { watch }));
  await access();
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{volumeId}',to_jsonb($2::text))
     WHERE "requestId"=$1`,
    [scope.requestId, randomUUID()],
  );
  await assert.rejects(access());
});

test("draining stops the writer administratively and a spare cannot mount its retained disk", async (t) => {
  const { pg, scope, node, admitted, evidence } = await runningDatabase(t);
  const { manageNode } = await import("../src/services/node-enrollment");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const writer = node.vms.get(scope.executionId)!;
  const other = await fixture();
  evidence.profiles.push(...other.evidence.profiles);
  await admitted(
    manageNode(writer.operatorId, {
      id: writer.nodeId,
      revision: 3,
      action: "drain",
    }),
  );
  await admitted(reconcileExecutions("cleanupOnly"));
  const stopped = await pg.read();
  assert.equal(stopped?.execution?.postgresStopReason, "administrative");
  assert.equal(stopped.retainedDatabase, true);
  assert.equal(stopped.execution.volumeId, writer.volumeId);
  assert.equal(node.vms.has(writer.executionId), false);
  pg.input.requestId = randomUUID();
  assert.equal((await pg.start()).state, "waiting");
  await pg.cancel();
});

test("a writer stop delivered after revocation cannot return its capacity even after the lease expires", async (t) => {
  const { pg, scope, node, admitted, owner, transport, checkExecution } =
    await runningDatabase(t);
  const { manageNode } = await import("../src/services/node-enrollment");
  const { reconcileExecutions, executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { accountPlan } = await import("../src/services/account");
  const writer = node.vms.get(scope.executionId)!;
  const balance = (await admitted(accountPlan(owner))).balance;
  assert.ok(balance.reservedMilliCuMs > 0);
  transport.send = async (command) => {
    const proof = node.execute(command);
    await admitted(
      manageNode(writer.operatorId, {
        id: writer.nodeId,
        action: "revoke",
        revision: 1,
      }),
    );
    return proof;
  };
  await admitted(checkExecution(owner, { ...pg.input, action: "stop" }));
  assert.equal(node.vms.has(writer.executionId), false);
  const afterExpiry = new Date(writer.leaseExpiresAt + 60000).toISOString();
  await atReset(afterExpiry, async () => {
    await admitted(reconcileExecutions("cleanupOnly"));
    const incidents = await admitted(executionIncidents(writer.operatorId));
    const incident = incidents.find(
      (item) => item.executionId === writer.executionId,
    );
    assert.equal(incident?.reason, "Node revoked");
    assert.equal(incident.recoverable, false);
    await assert.rejects(
      admitted(recoverExecution(writer.operatorId, incident)),
    );
    assert.equal((await pg.read())?.state, "recovery");
    assert.deepEqual((await admitted(accountPlan(owner))).balance, balance);
    await assert.rejects(
      admitted(requestStart(owner, { ...pg.input, requestId: randomUUID() })),
    );
  });
});

test("the signed monthly cutoff restores a funded writer only after detach in the next UTC grant", async (t) => {
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions, restoreQuotaStops } =
    await import("../src/services/bounded-executions");
  const midnight = Date.UTC(2028, 1, 1);
  const at = <A>(seconds: number, inspect: () => Promise<A>) =>
    atReset(new Date(midnight + seconds * 1000).toISOString(), inspect);
  const { owner, scope, pg, node, admitted, transport, checkExecution } =
    await at(-160, () => runningDatabase(t));
  const original = node.vms.get(scope.executionId)!;
  assert.equal(original.expiresAt, midnight - 1);
  const restore = () => admitted(restoreQuotaStops());
  const read = () => admitted(accountPlan(owner));
  const writers = () => [...node.vms.values()].filter((vm) => vm.postgres);

  node.elapsed = () => 41000;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await at(-59, async () => {
    await admitted(reconcileExecutions());
    assert.equal(writers().length, 0);
    await restore();
    assert.equal((await pg.read())?.state, "recovery");
  });

  await at(1, async () => {
    await db.query(
      'UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp() WHERE id=$1',
      [original.nodeId],
    );
    await restore();
    assert.equal(writers().length, 0);
    transport.send = (command) => node.execute(command);
    await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
    assert.equal((await pg.read())?.state, "released");
    await Promise.all([restore(), restore()]);
    assert.equal(writers().length, 1);
    const [next] = writers();
    assert.equal(next!.generation, original.generation + 1);
    assert.equal(next!.volumeId, original.volumeId);
    assert.equal(next!.postgres!.initialize, false);
    assert.equal(next!.expiresAt, Date.UTC(2028, 2, 1) - 1);
    const current = await read();
    assert.equal(current.usage.usedMilliCuMs, 0);
    assert.equal(current.balance.reservedMilliCuMs, 75000000);
  });
  assert.equal((await at(-1, read)).usage.usedMilliCuMs, 10250000);
});

test("cleanup workers fence a paid writer at expiry even with admission closed and preserve its original usage", async (t) => {
  const { owner, pg, scope, admitted, node } = await runningDatabase(t, true);
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions, restoreQuotaStops } =
    await import("../src/services/bounded-executions");
  const read = () => admitted(accountPlan(owner));
  const before = await read();
  const sweep = () => admitted(reconcileExecutions("cleanupOnly"));
  await sweep();
  assert.ok(node.vms.has(scope.executionId));
  node.elapsed = () => 14000;
  await atReset(before.resetsAt, async () => {
    await Promise.all([sweep(), sweep()]);
    assert.equal(node.vms.has(scope.executionId), false);
    assert.equal((await pg.read())?.state, "released");
    await admitted(restoreQuotaStops());
    assert.equal((await pg.read())?.execution?.executionId, scope.executionId);
    const after = await read();
    assert.equal(after.plan, "Free");
    assert.equal(after.usage.usedMilliCuMs, 0);
    await assert.rejects(
      admitted(requestStart(owner, { ...pg.input, requestId: randomUUID() })),
      { _tag: "SizeUnavailable" },
    );
  });
  assert.equal((await read()).usage.usedMilliCuMs, 56000000);
});

test("a database uses its last funded minute for shutdown and retains the hold through a lost stop", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  // Model the shortened hard deadline at the end of a UTC grant.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution ||
       jsonb_build_object('expiresAt',(execution->>'issuedAt')::bigint+59000)
     WHERE "requestId"=$1`,
    [scope.requestId],
  );
  await bindFixtureGrant(scope.requestId);
  node.elapsed = () => 14000;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await Promise.all([
    admitted(reconcileExecutions()),
    admitted(reconcileExecutions()),
  ]);
  assert.equal(node.vms.has(scope.executionId), false);
  assert.equal((await pg.read())?.state, "recovery");
  const pending = await admitted(accountPlan(owner));
  assert.equal(pending.balance.reservedMilliCuMs, 14_750_000);
  assert.equal(pending.usage.usedMilliCuMs, 0);
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  await admitted(reconcileExecutions());
  const settled = await admitted(accountPlan(owner));
  assert.equal(settled.balance.reservedMilliCuMs, 0);
  assert.equal(settled.usage.usedMilliCuMs, 3_500_000);
});

test("a racing renewal cannot spend another project's unissued hold or lose the funded heartbeat", async (t) => {
  const {
    owner,
    pg,
    scope,
    service,
    admitted,
    node,
    image,
    transport,
    checkExecution,
  } = await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const guest = node.vms.get(scope.executionId)!;
  // The original five minutes at 0.25 CU and the other project's two
  // minutes at 0.5 CU fit exactly, including time for a graceful stop.
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-135000000
     WHERE "ownerId"=$1`,
    [owner],
  );
  const sibling = await service(owner);
  assert.equal((await sibling.start()).state, "reserved");
  const balance = async () => (await admitted(accountPlan(owner))).balance;
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 135_000_000,
    availableMilliCuMs: 0,
  });

  // Keep the node's lease and issued identity intact. Advance to renewal
  // with a recent liveness observation from the disposable SQL broker.
  await delay(30_100);
  await observeReadyDatabases(scope.requestId);
  const beat = async () => {
    await db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb($2::bigint))
       WHERE "requestId"=$1`,
      [scope.requestId, Date.now() - 12000],
    );
    await Promise.all([
      admitted(reconcileExecutions()),
      admitted(reconcileExecutions()),
    ]);
  };
  transport.send = (command) =>
    node.attest(command, {
      state: "running",
      runningMs: 30000,
      stage: "ready",
      image,
      bootId: guest.bootId,
      credentialId: guest.credentialId,
      postgresQuota: {
        projectBytes: 1_001_390_080,
        volumeBytes: 3_150_004_224,
      },
    });
  await beat();
  assert.equal(
    (await pg.read())?.execution?.leaseExpiresAt,
    guest.leaseExpiresAt,
  );
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 127_500_000,
    availableMilliCuMs: 0,
  });
  await sibling.cancel();
  // The renewal commits before a worker loses its reply. Never reuse the
  // additional time until the exact execution is fenced.
  transport.send = () => null;
  await beat();
  const renewed = (await pg.read())!.execution!;
  assert.ok(renewed.leaseExpiresAt >= guest.leaseExpiresAt + 30000);
  assert.equal(renewed.state, "unknown");
  assert.equal(
    (await balance()).reservedMilliCuMs,
    (renewed.leaseExpiresAt - guest.issuedAt - 30000) * 250,
  );
  node.elapsed = () => 31000;
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  assert.deepEqual(await balance(), {
    reservedMilliCuMs: 0,
    availableMilliCuMs: 127_250_000,
  });
});

test("a retained PostgreSQL disk waits for its own host even with a fresh spare", async (t) => {
  const { owner, scope, admitted, pg, checkExecution, evidence, node } =
    await runningDatabase(t);
  const writer = node.vms.get(scope.executionId)!;
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  const spare = await fixture();
  evidence.profiles.push(...spare.evidence.profiles);
  const pool = await provisioningFixture(0);
  const databaseProfile = evidence.profiles.find(
    (item) => item.profileId === "pg-0.25",
  )!;
  const candidate = structuredClone(databaseProfile);
  candidate.measurements.hostId = pool.candidates[0]!;
  evidence.profiles.push(candidate);
  await pool.save(pool.edit);
  await db.query(
    `UPDATE "WorkloadNodes" SET "startedAt"=now()-interval '3 minutes',
     "finishedAt"=now()-interval '3 minutes' WHERE id=$1`,
    [writer.nodeId],
  );
  const restart = { ...pg.input, requestId: randomUUID() };
  const result = await admitted(requestStart(owner, restart));
  assert.equal(result.reason, "host");
  assert.equal(result.state, "waiting");
  assert.deepEqual(await pool.plans(), []);
});

test("an owner can keep a quota-stopped database off without starting another writer", async (t) => {
  const { owner, pg, scope, admitted, node, checkExecution } =
    await runningDatabase(t);
  const { reconcileExecutions, restoreQuotaStops } =
    await import("../src/services/bounded-executions");
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
     WHERE "ownerId"=$1`,
    [owner],
  );
  await admitted(reconcileExecutions("cleanupOnly"));
  const stopped = (await pg.read())?.execution;
  assert.equal(stopped?.postgresStopReason, "quota");
  assert.equal(node.vms.has(scope.executionId), false);
  const remaining = [...node.vms.keys()];
  const restart = { ...pg.input, requestId: randomUUID() };
  assert.equal(
    (await admitted(requestStart(owner, restart))).reason,
    "allowance",
  );
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000 WHERE "ownerId"=$1',
    [owner],
  );
  await admitted(restoreQuotaStops());
  const manual = (await pg.read())?.execution;
  assert.equal(manual?.postgresStopReason, "manual");
  assert.equal(manual.volumeId, stopped.volumeId);
  assert.deepEqual([...node.vms.keys()], remaining);
});

test("competing recovery workers reopen one quota-stopped writer only after funding and signed detach", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { reconcileExecutions, restoreQuotaStops } =
    await import("../src/services/bounded-executions");
  const original = node.vms.get(scope.executionId)!;
  const writers = () => [...node.vms.values()].filter((vm) => vm.postgres);
  const restore = () => admitted(restoreQuotaStops());
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [owner],
  );
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(reconcileExecutions("cleanupOnly"));
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+10000000 WHERE "ownerId"=$1',
    [owner],
  );
  await restore();
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal(writers().length, 0);
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  await restore();
  assert.equal((await pg.read())?.execution?.postgresStopReason, "quota");
  assert.equal(writers().length, 0);

  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="usedMilliCuMs"+3600000000 WHERE "ownerId"=$1',
    [owner],
  );
  await Effect.runPromise(restoreQuotaStops());
  assert.equal(writers().length, 0);
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await Promise.all([restore(), restore()]);
  await restore();
  assert.equal(writers().length, 1);
  const [next] = writers();
  assert.equal(next!.generation, original.generation + 1);
  assert.equal(next!.volumeId, original.volumeId);
  assert.equal(next!.postgres!.initialize, false);
  assert.equal((await pg.read())?.execution?.executionId, next!.executionId);
  await assert.rejects(
    admitted(checkExecution(owner, { ...scope, action: "stop" })),
  );
  assert.deepEqual(writers(), [next]);
});

test("a verified extension restores one suspended writer without a dashboard visit", async (t) => {
  const { owner, pg, scope, admitted, node } = await runningDatabase(t);
  const { reconcileExecutions, restoreQuotaStops } =
    await import("../src/services/bounded-executions");
  const { applyVerifiedComputePurchase } =
    await import("../src/services/compute-purchases");
  const original = node.vms.get(scope.executionId)!;
  const writers = () => [...node.vms.values()].filter((vm) => vm.postgres);
  const { rows } = await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"
    WHERE "ownerId"=$1 RETURNING "monthStart"::text`,
    [owner],
  );
  await admitted(reconcileExecutions("cleanupOnly"));
  assert.equal((await pg.read())?.execution?.postgresStopReason, "quota");
  assert.equal(writers().length, 0);

  const input = {
    ownerId: owner,
    monthStart: rows[0].monthStart,
    purchaseId: randomUUID(),
    cuHours: 100,
  };
  const buy = () => admitted(applyVerifiedComputePurchase(input));
  const recover = () => admitted(restoreQuotaStops());
  await Promise.all([buy(), buy(), recover()]);
  await Promise.all([recover(), recover()]);
  assert.equal(writers().length, 1);
  const [next] = writers();
  assert.equal(next!.volumeId, original.volumeId);
  assert.equal(next!.generation, original.generation + 1);
  assert.equal((await pg.read())?.exhausted, false);
});

test("another owner's exhausted grant cannot stop an idle database or suppress its heartbeat", async (t) => {
  const { owner, pg, scope, admitted, node, image, transport } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const stranger = randomUUID();
  await admitted(accountPlan(stranger));
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1`,
    [stranger],
  );
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb($2::bigint))
     WHERE "requestId"=$1`,
    [scope.requestId, Date.now() - 12000],
  );
  const guest = node.vms.get(scope.executionId)!;
  transport.send = (command) => {
    if (command.action === "stop") return node.execute(command);
    return node.attest(command, {
      state: "running",
      runningMs: 12000,
      stage: "ready",
      image,
      bootId: guest.bootId,
      credentialId: guest.credentialId,
      postgresQuota: {
        projectBytes: 1_001_390_080,
        volumeBytes: 3_150_004_224,
      },
    });
  };
  await admitted(reconcileExecutions());
  assert.ok(node.vms.has(scope.executionId));
  assert.equal((await pg.read())?.execution?.state, "running");
  assert.equal(
    (await admitted(accountPlan(owner))).usage.usedMilliCuMs,
    3_000_000,
  );
});

test("idle database heartbeats, concurrent replay and a recovered stop charge only new running time", async (t) => {
  const { owner, pg, scope, admitted, node, image, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const read = async () => (await admitted(accountPlan(owner))).usage;
  const guest = node.vms.get(scope.executionId)!;
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=3600000001 WHERE "ownerId"=$1`,
    [owner],
  );
  const heartbeat = async (runningMs: number) => {
    transport.send = (command) =>
      node.attest(command, {
        state: "running",
        runningMs,
        stage: "ready",
        image,
        bootId: guest.bootId,
        credentialId: guest.credentialId,
        postgresQuota: {
          projectBytes: 1_001_390_080,
          volumeBytes: 3_150_004_224,
        },
      });
    await db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{heartbeatAt}',to_jsonb($2::bigint))
       WHERE "requestId"=$1`,
      [scope.requestId, Date.now() - 12000],
    );
    await Promise.all([
      admitted(reconcileExecutions()),
      admitted(reconcileExecutions()),
    ]);
  };
  await heartbeat(8001);
  assert.equal((await read()).usedMilliCuMs, 3_602_000_251);
  await heartbeat(8001);
  assert.equal((await read()).usedMilliCuMs, 3_602_000_251);
  await heartbeat(12001);
  assert.equal((await read()).usedMilliCuMs, 3_603_000_251);

  node.elapsed = () => 16001;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal((await read()).usedMilliCuMs, 3_603_000_251);
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  assert.equal((await pg.read())?.state, "released");
  const usage = await read();
  assert.equal(usage.usedMilliCuMs, 3_604_000_251);
  assert.equal(usage.unattributedMilliCuMs, 3_600_000_001);
  assert.equal(usage.projects[0]?.usedMilliCuMs, 4_000_250);
});

test("signed usage spends included compute first, then the earliest expiry, even after a lost stop", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputePurchase, CarryForwardMonths } =
    await import("../src/services/compute-purchases");
  const read = () => admitted(accountPlan(owner));
  const { monthStart } = await read();
  const add = (months: number) =>
    admitted(
      applyVerifiedComputePurchase({
        ownerId: owner,
        monthStart,
        purchaseId: randomUUID(),
        cuHours: 100,
      }).pipe(Effect.provideService(CarryForwardMonths, months)),
    );
  await add(1);
  await add(0);
  // The first 25,000 units fit included compute, then 50 in the shorter
  // purchase and 200 in the other. The signed duration is 101 ms at 0.25 CU.
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-25000 WHERE "ownerId"=$1',
    [owner],
  );
  await db.query(
    'UPDATE "ComputeExtensions" SET "spentMilliCuMs"="grantedMilliCuMs"-50 WHERE "ownerId"=$1 AND "carryForwardMonths"=0',
    [owner],
  );
  node.elapsed = () => 101;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal((await read()).extensions[1]?.spentMilliCuMs, 0);
  transport.send = (command) => node.execute(command);
  const retry = () =>
    admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  await Promise.allSettled([retry(), retry()]);
  assert.equal((await pg.read())?.state, "released");
  const paid = await read();
  assert.equal(paid.usage.usedMilliCuMs, 720_000_000_250);
  assert.deepEqual(
    paid.extensions.map((row) => row.remainingMilliCuMs),
    [0, 359_999_999_800],
  );
  assert.equal(paid.balance.availableMilliCuMs, 359_999_999_800);
  assert.equal(paid.exhausted, false);

  // A verified upgrade revises the included total. Earlier purchased
  // usage stays spent and cannot reduce the new included amount twice.
  const { applyVerifiedComputeUpgrade } =
    await import("../src/services/compute-purchases");
  const upgrade = () =>
    admitted(
      applyVerifiedComputeUpgrade({
        ownerId: owner,
        monthStart,
        plan: "Starter",
        includedMilliCuMs: 3_960_000_000_000,
      }),
    );
  await Promise.all([upgrade(), upgrade()]);
  const upgraded = await read();
  assert.equal(upgraded.plan, "Starter");
  assert.equal(upgraded.includedCuHours, 1100);
  assert.deepEqual(upgraded.usage, paid.usage);
  assert.deepEqual(upgraded.extensions, paid.extensions);
  assert.equal(upgraded.includedRemainingMilliCuMs, 3_240_000_000_000);
  assert.equal(upgraded.balance.availableMilliCuMs, 3_599_999_999_800);
});

async function atReset<A>(resetsAt: string, inspect: () => Promise<A>) {
  await db.query(`CREATE FUNCTION clock_timestamp() RETURNS timestamptz
    LANGUAGE sql VOLATILE AS $$ SELECT '${resetsAt}'::timestamptz $$`);
  try {
    return await inspect();
  } finally {
    await db.query("DROP FUNCTION clock_timestamp()");
  }
}

test("a lost stop holds only the carry-forward portion through reset and settles once against the old month", async (t) => {
  const {
    owner,
    pg,
    scope,
    admitted,
    node,
    transport,
    checkExecution,
    service,
  } = await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const { applyVerifiedComputePurchase, CarryForwardMonths } =
    await import("../src/services/compute-purchases");
  const read = () => admitted(accountPlan(owner));
  const { monthStart, resetsAt } = await read();
  for (const months of [0, 1]) {
    await admitted(
      applyVerifiedComputePurchase({
        ownerId: owner,
        monthStart,
        purchaseId: randomUUID(),
        cuHours: 100,
      }).pipe(Effect.provideService(CarryForwardMonths, months)),
    );
  }
  const sibling = await service(owner);
  // A 300 s lease at 0.25 CU still holds 75 million. The old included
  // balance covers 10 million and the expiring extension covers 5 million.
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-10000000 WHERE "ownerId"=$1',
    [owner],
  );
  await db.query(
    'UPDATE "ComputeExtensions" SET "spentMilliCuMs"="grantedMilliCuMs"-case when "carryForwardMonths"=0 then 5000000 else 70000000 end WHERE "ownerId"=$1',
    [owner],
  );
  node.elapsed = () => 80000;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  assert.equal((await pg.read())?.state, "recovery");
  await atReset(resetsAt, async () => {
    const next = await read();
    assert.deepEqual(next.balance, {
      availableMilliCuMs: 720_010_000_000,
      reservedMilliCuMs: 60_000_000,
    });
    await db.query(
      'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1 AND "monthStart"=$2',
      [owner, next.monthStart],
    );
    await db.query(
      'UPDATE "WorkloadNodes" SET "startedAt"=clock_timestamp(),"finishedAt"=clock_timestamp() WHERE id=(select "nodeId" from "ResourceStarts" where "requestId"=$1)',
      [scope.requestId],
    );
    assert.equal((await sibling.start()).reason, "allowance");
    transport.send = (command) => node.execute(command);
    const retry = () =>
      admitted(checkExecution(owner, { ...scope, action: "inspect" }));
    await Promise.allSettled([retry(), retry()]);
    assert.equal((await pg.read())?.state, "released");
  });
  const old = await read();
  assert.equal(old.usage.usedMilliCuMs, 720_010_000_000);
  const after = await atReset(resetsAt, read);
  assert.equal(after.usage.usedMilliCuMs, 720_000_000_000);
  assert.equal(after.extensions[0]?.expired, true);
  assert.equal(after.extensions[0]?.spentMilliCuMs, 360_000_000_000);
  assert.deepEqual(after.balance, {
    availableMilliCuMs: 65_000_000,
    reservedMilliCuMs: 0,
  });
});

test("late cleanup stays in the original grant after a UTC reset and loss of project access", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const original = await admitted(accountPlan(owner));
  const nextMonth = () =>
    atReset(original.resetsAt, () => admitted(accountPlan(owner)));
  node.elapsed = () => 101;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  const renewed = await nextMonth();
  assert.notEqual(renewed.monthStart, original.monthStart);
  assert.equal(renewed.usage.usedMilliCuMs, 0);
  assert.deepEqual(renewed.balance, {
    availableMilliCuMs: 720_000_000_000,
    reservedMilliCuMs: 0,
  });
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  assert.equal((await pg.read())?.state, "released");
  // A late stop releases hardware now but settles compute in the old month.
  assert.equal(renewed.capacity.activeCu, 0.25);
  assert.equal(renewed.capacity.steadyCu, 0.25);
  assert.equal(renewed.capacity.persistentBytes, 1_000_000_000);
  assert.deepEqual(await nextMonth(), {
    ...renewed,
    capacity: { ...renewed.capacity, activeCu: 0, steadyCu: 0 },
  });
  const nextOwner = randomUUID();
  await db.query(
    `UPDATE "Projects" SET "userId"=$1, name='Private rename' WHERE id=$2`,
    [nextOwner, scope.projectId],
  );
  const history = (await admitted(accountPlan(owner))).usage;
  assert.equal(history.usedMilliCuMs, 25250);
  assert.equal(history.projects[0]?.name, null);
  assert.equal(history.projects[0]?.resources[0]?.name, null);
  assert.deepEqual((await admitted(accountPlan(nextOwner))).usage.projects, []);
});

test("an incomplete restored lease cannot make unverified allowance available to a sibling", async (t) => {
  const { owner, scope, service } = await runningDatabase(t);
  const sibling = await service(owner);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution-'leaseExpiresAt'
     WHERE "requestId"=$1`,
    [scope.requestId],
  );
  await assert.rejects(sibling.start(), { _tag: "DefinitionUnavailable" });
  assert.equal(await sibling.read(), null);
});

test("a partial restore cannot charge a confirmed interval a second time", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  // Simulate restoring the detail table from before a 2 s heartbeat.
  // Both the execution and the grant still include those two seconds.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{runningMs}','2000')
     WHERE "requestId"=$1`,
    [scope.requestId],
  );
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=500000 WHERE "ownerId"=$1`,
    [owner],
  );
  node.elapsed = () => 3000;
  transport.send = (command) => node.execute(command);
  await assert.rejects(
    admitted(checkExecution(owner, { ...scope, action: "stop" })),
    { _tag: "DefinitionUnavailable" },
  );
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal(
    (await admitted(accountPlan(owner))).usage.usedMilliCuMs,
    500000,
  );
});

test("a signed stop cannot charge the wrong profile after a partial restore", async (t) => {
  const { owner, pg, scope, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const original = await db.query(
    'SELECT hardware FROM "ResourceStarts" WHERE "requestId"=$1',
    [scope.requestId],
  );
  const restore = (hardware: object) =>
    db.query('UPDATE "ResourceStarts" SET hardware=$2 WHERE "requestId"=$1', [
      scope.requestId,
      hardware,
    ]);
  node.elapsed = () => 2000;
  transport.send = async (command) => {
    const proof = node.execute(command);
    await restore({
      ...original.rows[0].hardware,
      profileId: "pg-2",
      cpuMillicores: 2000,
      memoryBytes: 8000000000,
      milliCu: 2000,
    });
    return proof;
  };
  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  assert.equal((await admitted(accountPlan(owner))).usage.usedMilliCuMs, 0);
  assert.equal((await pg.read())?.state, "recovery");
  await restore(original.rows[0].hardware);
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  assert.equal(
    (await admitted(accountPlan(owner))).usage.usedMilliCuMs,
    500000,
  );
});

test("a denied restart preserves the quota stop and exact disk after allowance restoration", async (t) => {
  const { scope, owner, pg, admitted, node, transport, checkExecution } =
    await runningDatabase(t);
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { accountPlan } = await import("../src/services/account");
  const original = (await pg.read())!.execution!;
  const siblings = [...node.vms.values()].filter((item) => !item.postgres);
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs" WHERE "ownerId"=$1',
    [owner],
  );
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await admitted(reconcileExecutions());
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal((await admitted(accountPlan(owner))).usedCuHours, 200);
  transport.send = (command) => node.execute(command);
  await admitted(checkExecution(owner, { ...scope, action: "inspect" }));
  const duration = node.durations.get(original.executionId)!;
  assert.ok(duration > 0);
  const used = (720_000_000_000 + 250 * duration) / 3_600_000_000;
  assert.equal((await admitted(accountPlan(owner))).usedCuHours, used);
  const restart = { ...pg.input, requestId: randomUUID() };
  assert.equal(
    (await admitted(requestStart(owner, restart))).reason,
    "allowance",
  );
  await db.query(
    'UPDATE "MonthlyComputeGrants" SET "includedMilliCuMs"="includedMilliCuMs"+3600000000 WHERE "ownerId"=$1',
    [owner],
  );
  const stopped = await pg.read();
  assert.equal(stopped?.execution?.postgresStopReason, "quota");
  assert.equal(stopped?.execution?.volumeId, original.volumeId);
  assert.equal(stopped?.exhausted, false);
  assert.equal((await admitted(accountPlan(owner))).usedCuHours, used);
  assert.deepEqual([...node.vms.values()], siblings);
});

test("retiring a stopped database's project keeps owner cleanup available without permitting a restart", async (t) => {
  const { scope, owner, pg, service, admitted, checkExecution } =
    await runningDatabase(t);
  const { runRetirement } = await import("../src/services/apps");
  const { retireProjectEffect, listRetiredProjects } =
    await import("../src/services/project-retirement");
  const { retireService } = await import("../src/services/service-retirement");
  const { postgresDisks } = await import("../src/services/postgres-retention");
  const target = { ...pg.target, environmentId: scope.environmentId };
  const jobId = randomUUID();
  const otherDatabaseId = randomUUID();
  await db.query(
    `INSERT INTO "ProjectServices" (id,"projectId","createdBy",kind,name,retirement)
      VALUES ($1,$2,$3,'job','Reports',null), ($4,$2,$5,'database','Foreign',$6)`,
    [
      jobId,
      target.projectId,
      owner,
      otherDatabaseId,
      randomUUID(),
      { environmentId: target.environmentId, pending: [] },
    ],
  );

  await admitted(checkExecution(owner, { ...scope, action: "stop" }));
  const retired = await runRetirement(
    retireProjectEffect(target.projectId, owner),
    "project",
  );
  assert.deepEqual(retired.retiredServices, []);
  assert.deepEqual(
    retired.services.map((item) => item.id),
    [target.serviceId],
  );
  for (const serviceId of [jobId, otherDatabaseId]) {
    await assert.rejects(
      admitted(retireService(owner, { ...target, serviceId })),
      {
        _tag: "ProjectUnavailable",
      },
    );
  }
  assert.equal(await pg.read(), null);
  await assert.rejects(
    admitted(requestStart(owner, { ...pg.input, requestId: randomUUID() })),
  );
  await assert.rejects(admitted(retireService(randomUUID(), target)));
  await assert.rejects(admitted(postgresDisks(randomUUID(), target)));
  assert.equal(
    (await admitted(postgresDisks(owner, target)))[0]?.revision,
    undefined,
  );
  assert.equal((await admitted(retireService(owner, target))).pending, 0);
  assert.ok((await admitted(postgresDisks(owner, target)))[0]?.revision);
  const [project] = await runRetirement(listRetiredProjects(owner), "project");
  assert.equal(project?.retiredServices[0]?.id, target.serviceId);
  assert.equal(await pg.read(), null);
  // The detached disk still consumes half the Free storage allowance.
  await service(owner, "database");
  await assert.rejects(service(owner, "database"), { _tag: "StorageLimit" });
});

test("only a settled retirement and exact signed detach authorize one owner deletion", async (t) => {
  const { scope, owner, pg, admitted, node, service, transport } =
    await runningDatabase(t);
  const guest = node.vms.get(scope.executionId)!;
  const { bootId, credentialId, ...writer } = guest;
  assert.ok(bootId && credentialId);
  const { retireService } = await import("../src/services/service-retirement");
  const { postgresDisks, deletePostgresData } =
    await import("../src/services/postgres-retention");
  const target = { ...pg.target, environmentId: scope.environmentId };
  const retire = () => admitted(retireService(owner, target));
  const disks = () => admitted(postgresDisks(owner, target));
  transport.send = () => null;
  assert.equal((await retire()).pending, 1);
  assert.deepEqual(await disks(), []);
  transport.send = (command) => node.execute(command);
  assert.equal((await retire()).pending, 0);
  const [disk] = await disks();
  assert.ok(disk?.revision);
  const input = {
    ...target,
    revision: disk.revision,
    volumeId: disk.volumeId,
    confirm: "delete-disk-and-backups" as const,
  };
  const remove = (change = {}, user = owner) =>
    admitted(deletePostgresData(user, { ...input, ...change }));
  await assert.rejects(remove({}, randomUUID()));
  await assert.rejects(remove({ volumeId: randomUUID() }));
  await assert.rejects(remove({ environmentId: randomUUID() }));
  await assert.rejects(remove({ revision: "0".repeat(64) }));
  const {
    rows: [saved],
  } = await db.query(
    'SELECT execution FROM "ResourceStarts" WHERE "requestId"=$1',
    [scope.requestId],
  );
  const replace = (change: object) =>
    db.query('UPDATE "ResourceStarts" SET execution=$1 WHERE "requestId"=$2', [
      { ...saved.execution, ...change },
      scope.requestId,
    ]);
  await replace({
    cleanupReceipt: {
      ...saved.execution.cleanupReceipt,
      signature: "a".repeat(86),
    },
  });
  assert.equal((await disks())[0]?.revision, undefined);
  await assert.rejects(remove());
  await replace({ retainedVolumeId: randomUUID() });
  await assert.rejects(remove());
  await replace({ postgresRestore: { state: "checking" } });
  assert.equal((await disks())[0]?.revision, undefined);
  await assert.rejects(remove());
  await replace({});
  await Promise.all([remove(), remove()]);
  assert.equal((await disks())[0]?.state, "pending");
  // Until the private broker confirms removal this still consumes 1 GB.
  await service(owner, "database");
  await assert.rejects(service(owner, "database"), { _tag: "StorageLimit" });

  const { detachedPostgresFile, processPostgresDeletion } =
    await import("../src/services/postgres-retirement-broker");
  const root = await mkdtemp(join(tmpdir(), "nmt-retention-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, guest.volumeId + ".disk");
  const other = join(root, "other.disk");
  await writeFile(path, "owned");
  await writeFile(other, "other");
  const identity = await lstat(path, { bigint: true });
  const volume = detachedPostgresFile(writer, root, identity);
  await rename(path, path + ".saved");
  await rename(other, path);
  await assert.rejects(admitted(processPostgresDeletion(volume)));
  assert.equal(await readFile(path, "utf8"), "other");
  assert.equal((await disks())[0]?.state, "retry");
  await rename(path, other);
  await rename(path + ".saved", path);
  await remove();
  await admitted(
    processPostgresDeletion({
      ...volume,
      writer: { ...writer, executionId: randomUUID() },
    }),
  );
  assert.equal(await readFile(path, "utf8"), "owned");
  await admitted(
    processPostgresDeletion({
      ...volume,
      async remove(target) {
        const receipt = await volume.remove(target);
        return { ...receipt, revision: "a".repeat(64) };
      },
    }),
  );
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.equal((await disks())[0]?.state, "retry");
  await assert.rejects(service(owner, "database"), { _tag: "StorageLimit" });
  await remove();
  const restarted = detachedPostgresFile(writer, root, identity);
  await admitted(processPostgresDeletion(restarted));
  assert.equal((await disks())[0]?.state, "deleted");
  assert.equal(await readFile(other, "utf8"), "other");
  await service(owner, "database");
});

test("database snapshots racing across two projects can claim only one Free slot", async (t) => {
  const { scope, owner, service, image, checkExecution, admitted } =
    await runningDatabase(t);
  const { postgresAccess } = await import("../src/services/postgres");
  const { SecretCustody } = await import("../src/services/secret-custody");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const sibling = await service(owner, "database");
  await sibling.start();
  await admitted(checkExecution(owner, { ...sibling.input, action: "start" }));
  const status = (await sibling.read())!;
  const other = {
    ...sibling.target,
    ownerId: owner,
    requestId: status.requestId,
    environmentId: status.environmentId,
    executionId: status.execution!.executionId,
  };
  await observeReadyDatabases(scope.requestId, other.requestId);
  const approval = { image, backups: true };
  const snapshot = (target: typeof scope, submissionId: string) =>
    Effect.runPromise(
      postgresAccess(target, {
        ...target,
        action: "snapshot",
        submissionId,
      }).pipe(
        Effect.provideService(PostgresAdmission, approval),
        Effect.provide(SecretCustody.layer),
        Effect.catchTag("SecretError", (error) => Effect.succeed(error.status)),
      ),
    );
  const requests = [scope, other].map((target) => ({
    target,
    submissionId: randomUUID(),
  }));
  const results = await Promise.all(
    requests.map(({ target, submissionId }) => snapshot(target, submissionId)),
  );
  assert.equal(results.filter((result) => result === 409).length, 1);
  const winner = results.findIndex(
    (result) => typeof result === "object" && "id" in result,
  );
  assert.ok(winner >= 0);
  const { target, submissionId } = requests[winner]!;
  assert.deepEqual(await snapshot(target, submissionId), results[winner]);
  assert.equal(await snapshot(requests[1 - winner]!.target, submissionId), 409);
  assert.equal(
    await snapshot({ ...target, ownerId: randomUUID() }, submissionId),
    404,
  );
});

test("uncertain encrypted WAL and verified base backups share one limit apart from compute and public transfer", async (t) => {
  const { scope, request, points } = await restorableDatabase(t);
  const { accountPlan } = await import("../src/services/account");
  const read = () => Effect.runPromise(accountPlan(scope.ownerId));
  const before = await read();
  assert.equal(before.capacity.backupBytes, 58);
  assert.equal(before.capacity.outboundBytes, 0);
  await db.query(
    `INSERT INTO "PostgresWal" (id,"ownerId","projectId","serviceId","environmentId","requestId","executionId","volumeId",batch,manifest,state,bytes)
     SELECT gen_random_uuid(),"ownerId","projectId","serviceId","environmentId","requestId","executionId","volumeId",'{}',
       '{"bytes":7999999942}','failed',7999999942 FROM "PostgresBackups" WHERE id=$1`,
    [points[0]],
  );
  const full = await read();
  assert.equal(full.capacity.backupBytes, 8000000000);
  assert.equal(full.capacity.backupSpaceAvailable, false);
  assert.equal(
    await request({ action: "snapshot", submissionId: randomUUID() }),
    409,
  );
  assert.deepEqual(full.balance, before.balance);
  assert.equal(full.capacity.persistentBytes, 1000000000);
  assert.equal(full.capacity.objectBytes, before.capacity.objectBytes);
  assert.equal(full.capacity.outboundBytes, 0);
});

async function restorableDatabase(t: TestContext) {
  const { scope, image, pg, node } = await runningDatabase(t);
  const { database } = await import("@repo/database");
  const { PostgresBackups } = await import("@repo/database/schema");
  const { postgresPassword } = await import("../src/services/scoped-secrets");
  const { postgresAccess } = await import("../src/services/postgres");
  const { SecretCustody } = await import("../src/services/secret-custody");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const Redacted = await import("effect/Redacted");
  const { ownerId, projectId, serviceId, environmentId } = scope;
  const volumeId = (await pg.read())!.execution!.volumeId;
  const roots = {
    legacy: Redacted.make(randomBytes(32).toString("hex")),
    service: Redacted.make(randomBytes(32).toString("hex")),
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const custody = yield* SecretCustody;
      const password = yield* Effect.tryPromise(() =>
        database.transaction((tx) =>
          postgresPassword(
            tx,
            { ownerId, projectId, serviceId, environmentId },
            volumeId,
            "consumer",
            roots,
            custody,
            true,
          ),
        ),
      );
      Redacted.value(password).fill(0);
      Redacted.wipeUnsafe(password);
    }).pipe(Effect.provide(SecretCustody.layer), Effect.scoped),
  );

  const now = Date.now();
  const points = [randomUUID(), randomUUID()];
  await database.insert(PostgresBackups).values(
    points.map((id) => ({
      ...scope,
      id,
      volumeId,
      kind: "scheduled" as const,
      state: "verified" as const,
      createdAt: now,
      verifiedAt: now,
      expiresAt: now + 86_400_000,
      bytes: 29,
      manifest: {
        keyVersion: "synthetic",
        length: 1,
        bytes: 29,
        sha256: "a".repeat(64),
      },
    })),
  );
  const request = (
    input:
      | { action: "snapshot"; submissionId: string }
      | { action: "restore"; submissionId: string; backupId: string },
  ) =>
    Effect.runPromise(
      postgresAccess(scope, { ...scope, ...input }).pipe(
        Effect.provideService(PostgresAdmission, { image, backups: true }),
        Effect.provide(SecretCustody.layer),
        Effect.catchTag("SecretError", (error) => Effect.succeed(error.status)),
      ),
    );
  const submit = (submissionId: string, backupId: string) =>
    request({ action: "restore", submissionId, backupId });
  await observeReadyDatabases(scope.requestId);
  return { scope, image, volumeId, pg, node, points, submit, request };
}

async function upgradeCandidate(t: TestContext) {
  const { scope, image, points, pg } = await restorableDatabase(t);
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const { postgresAccess } = await import("../src/services/postgres");
  const { SecretCustody } = await import("../src/services/secret-custody");
  // Model an existing volume from the previous catalog. Only the browser
  // fixture boots the two engines and exercises the actual handoff.
  await db.query(
    `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{postgres,version}', '"18.4"')
     WHERE "requestId"=$1`,
    [scope.requestId],
  );
  await bindFixtureGrant(scope.requestId);
  const upgrade = {
    from: { version: "18.4", image },
    to: { version: "18.6", image: "sha256:" + "9".repeat(64) },
  };
  const submit = (submissionId: string) =>
    Effect.runPromise(
      postgresAccess(scope, {
        ...scope,
        action: "upgrade",
        submissionId,
        backupId: points[0]!,
        upgrade,
      }).pipe(
        Effect.provideService(PostgresAdmission, {
          image: upgrade.to.image,
          backups: true,
          upgrade,
        }),
        Effect.provide(SecretCustody.layer),
        Effect.catchTag("SecretError", (error) => Effect.succeed(error.status)),
      ),
    );
  return { pg, submit, otherPoint: points[1]! };
}

test("an upgrade cannot reuse another backup's submission ID", async (t) => {
  const { pg, submit, otherPoint } = await upgradeCandidate(t);
  const id = randomUUID();
  await db.query('UPDATE "PostgresBackups" SET "submissionId"=$1 WHERE id=$2', [
    id,
    otherPoint,
  ]);
  assert.equal(await submit(id), 409);
  assert.equal((await pg.read())?.execution?.restore, undefined);
  assert.deepEqual(await submit(randomUUID()), { accepted: true });
});

test("an upgrade with one backup byte left keeps the writer available", async (t) => {
  const { pg, submit, otherPoint } = await upgradeCandidate(t);
  const { planTerms } = await import("../src/services/platform-catalog");
  const used = planTerms("Free").maxBackupObjectBytes - 29 - 1;
  await db.query(
    `UPDATE "PostgresBackups" SET bytes=$1,
       manifest=jsonb_set(manifest,'{bytes}',to_jsonb($1::bigint)) WHERE id=$2`,
    [used, otherPoint],
  );
  assert.equal(await submit(randomUUID()), 409);
  assert.equal((await pg.read())?.execution?.restore, undefined);
});

test("a restore waits for the current disk's queued snapshot", async (t) => {
  const { request, submit, points, pg, volumeId } = await restorableDatabase(t);
  const snapshot = await request({
    action: "snapshot",
    submissionId: randomUUID(),
  });
  assert.ok(typeof snapshot === "object" && "id" in snapshot);
  assert.equal(await submit(randomUUID(), points[0]!), 409);
  const run = (await pg.read())!.execution!;
  assert.equal(run.state, "running");
  assert.equal(run.volumeId, volumeId);
  assert.equal(run.restore, undefined);
});

test("a restore waits for a pending recovery time check on the source", async (t) => {
  const { scope, volumeId, submit, points } = await restorableDatabase(t);
  const { database } = await import("@repo/database");
  const { PostgresHistory } = await import("@repo/database/schema");
  await database.insert(PostgresHistory).values({
    ...scope,
    volumeId,
    requested: Date.now(),
  });
  assert.equal(await submit(randomUUID(), points[0]!), 409);
});

test("an owned restore serializes concurrent choices and binds retries to one point", async (t) => {
  const { scope, volumeId, pg, node, points, submit } =
    await restorableDatabase(t);
  assert.equal(await submit(randomUUID(), randomUUID()), 404);
  const requests = points.map((backupId) => ({
    submissionId: randomUUID(),
    backupId,
  }));
  const results = await Promise.all(
    requests.map(({ submissionId, backupId }) =>
      submit(submissionId, backupId),
    ),
  );
  const winner = results.findIndex(
    (result) => typeof result === "object" && "accepted" in result,
  );
  assert.ok(winner >= 0);
  assert.equal(results[1 - winner], 409);
  const { submissionId, backupId } = requests[winner]!;
  assert.deepEqual(await submit(submissionId, backupId), { accepted: true });
  assert.equal(await submit(submissionId, points[1 - winner]!), 409);
  const current = (await pg.read())!.execution!;
  assert.equal(current.restore?.state, "checking");
  assert.equal(current.state, "running");
  assert.equal(current.volumeId, volumeId);
  const writers = [...node.vms.values()].filter((guest) => guest.postgres);
  assert.deepEqual(
    writers.map((guest) => guest.executionId),
    [scope.executionId],
  );
});

test("a database resize cannot confirm a lost start after the range maximum loses approval", async (t) => {
  const {
    node,
    evidence,
    transport,
    admitted,
    image,
    pg,
    owner,
    scope,
    target,
    checkExecution,
    resizePostgres,
  } = await runningDatabase(t);
  for (const cu of [0.5, 1]) {
    evidence.profiles.push({
      ...target,
      profileId: "pg-" + cu,
      cpuMillicores: cu * 1000,
      memoryBytes: cu * 4_000_000_000,
    });
  }
  transport.send = (command) => {
    const receipt = node.execute(command);
    return command.action === "start" ? null : receipt;
  };
  await admitted(resizePostgres(scope, 0, { range: { min: 0.5, max: 2 } }));
  const next = (await pg.read())!;
  assert.equal(next.execution?.state, "unknown");
  const guest = node.vms.get(next.execution!.executionId)!;
  assert.equal(guest.cpuMillicores, 500);
  await db.query(
    `UPDATE "ResourceStarts" SET execution=execution || '{"postgresReady":true}'::jsonb
    WHERE "requestId"=$1`,
    [next.requestId],
  );
  transport.send = (command) =>
    node.attest(command, {
      state: "running",
      runningMs: node.runningMs(command),
      stage: "ready",
      image,
      bootId: guest.bootId,
      credentialId: guest.credentialId,
      postgresQuota: {
        projectBytes: 1_001_390_080,
        volumeBytes: 3_150_004_224,
      },
    });
  const inspect = () =>
    admitted(
      checkExecution(owner, {
        ...pg.target,
        requestId: next.requestId,
        action: "inspect",
      }),
    );
  target.status = "UNTESTED";
  await inspect();
  assert.equal((await pg.read())?.execution?.state, "unknown");
  assert.equal((await pg.read())?.savedDatabaseSize?.milliCu, 250);
  target.status = "VALIDATED";
  await inspect();
  assert.equal((await pg.read())?.execution?.state, "running");
  assert.equal((await pg.read())?.savedDatabaseSize?.milliCu, 500);
  assert.equal((await pg.read())?.execution?.executionId, guest.executionId);
});

test("a database resize holds the larger size until detach and accepts a concurrent manual stop", async (t) => {
  const {
    service,
    node,
    transport,
    admitted,
    pg,
    owner,
    scope,
    target,
    checkExecution,
    resizePostgres,
  } = await runningDatabase(t);
  const { executionId } = scope;
  const change = () => admitted(resizePostgres(scope, 0, { cu: 2 }));
  target.status = "UNTESTED";
  await assert.rejects(change(), { _tag: "SizeUnavailable" });
  target.status = "VALIDATED";
  // 0.25 CU for 300 s plus 2 CU for 300 s, short by one milli-CU-ms.
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-674999999 WHERE "ownerId"=$1`,
    [owner],
  );
  await assert.rejects(change(), {
    _tag: "ResizeUnavailable",
    reason: "allowance",
  });
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [owner],
  );
  assert.ok(node.vms.has(executionId));
  const waiting = barrier();
  const finish = barrier();
  transport.send = async (command) => {
    if (command.action === "stop") {
      waiting.resolve();
      await finish.promise;
    }
    return node.execute(command);
  };
  const pending = change();
  try {
    await Promise.race([waiting.promise, pending]);
    await assert.rejects(change(), { _tag: "ProjectUnavailable" });
    assert.equal((await pg.read())?.execution?.resizing, 2000);
    assert.equal((await (await service(owner)).start()).state, "reserved");
    assert.equal((await (await service(owner)).start()).state, "reserved");
    const other = await service(owner);
    assert.equal((await other.start()).reason, "account");
    await other.cancel();
    await admitted(checkExecution(owner, { ...pg.input, action: "stop" }));
    assert.ok(node.vms.has(executionId));
  } finally {
    finish.resolve();
    await pending;
  }
  const stopped = await pg.read();
  assert.equal(stopped?.execution?.postgresStopReason, "manual");
  assert.equal(stopped?.state, "released");
  assert.equal(stopped?.savedDatabaseSize?.milliCu, 250);
  assert.ok(![...node.vms.values()].some((vm) => vm.postgres));
});

test("a lost administrative database stop holds capacity until proof and an owner retry cannot convert it to an idle stop", async (t) => {
  const { service, run, node, scope, transport, refresh } =
    await leasedService(t);
  const { checkExecution, recoverExecution, executionIncidents } =
    await import("../src/services/bounded-executions");
  const { PostgresAdmission } =
    await import("../src/services/postgres-admission");
  const { accountPlan } = await import("../src/services/account");
  await refresh({ cpuMillicores: 8000 });
  const owner = randomUUID();
  const pg = await service(owner, "database");
  await pg.start();
  await run(
    checkExecution(owner, { ...pg.input, action: "start" }).pipe(
      Effect.provideService(PostgresAdmission, {
        image: "sha256:" + "8".repeat(64),
      }),
    ),
  );
  // This node has no private broker. A real guest was allocated but it has
  // never supplied SQL readiness, so recovery is the only safe action.
  const initial = (await pg.read())!.execution!;
  const incident = (await run(executionIncidents(scope.ownerId))).find(
    (item) => item.executionId === initial.executionId,
  )!;
  transport.send = (command) => {
    node.execute(command);
    return null;
  };
  await run(
    recoverExecution(scope.ownerId, {
      executionId: incident.executionId,
      generation: incident.generation,
      sequence: incident.sequence,
    }),
  );
  assert.equal((await pg.read())?.state, "recovery");
  assert.equal((await run(accountPlan(owner))).usedCuHours, 0);
  await assert.rejects(
    run(requestStart(owner, { ...pg.input, requestId: randomUUID() })),
  );
  transport.send = (command) => node.execute(command);
  await run(checkExecution(owner, { ...pg.input, action: "stop" }));
  const final = await pg.read();
  assert.equal(final?.state, "released");
  assert.equal(final.execution?.postgresStopReason, "administrative");
  const duration = node.durations.get(initial.executionId)!;
  assert.ok(duration > 0);
  const plan = await run(accountPlan(owner));
  assert.equal(plan.usedCuHours, (250 * duration) / 3_600_000_000);
  assert.deepEqual(plan.usage, {
    usedMilliCuMs: 250 * duration,
    unattributedMilliCuMs: 0,
    projects: [
      {
        id: pg.target.projectId,
        name: "Shop",
        usedMilliCuMs: 250 * duration,
        resources: [
          {
            serviceId: pg.target.serviceId,
            name: "Inventory",
            workload: "database",
            usedMilliCuMs: 250 * duration,
          },
        ],
      },
    ],
  });
  assert.deepEqual((await run(accountPlan(randomUUID()))).usage.projects, []);
});

test("service retirement returns unissued hardware and blocks delayed starts without reserving unused storage", async () => {
  const { retireService } = await import("../src/services/service-retirement");
  const { service, refresh, retry, run } = await fixture();
  await refresh({ cpuMillicores: 3000 });
  const owner = randomUUID();
  const app = await service(owner);
  const competing = await service(owner);
  assert.equal((await app.start()).state, "reserved");
  assert.equal((await competing.start()).state, "waiting");
  const {
    rows: [project],
  } = await db.query(
    'SELECT "productionEnvironmentId" FROM "Projects" WHERE id=$1',
    [app.target.projectId],
  );
  const target = {
    ...app.target,
    environmentId: project.productionEnvironmentId,
  };
  assert.equal((await run(retireService(owner, target))).pending, 0);
  await assert.rejects(app.start(), { _tag: "ProjectUnavailable" });
  await retry();
  assert.equal((await competing.read())?.state, "reserved");
  for (let index = 0; index < 6; index++) {
    await service(owner);
  }
  await assert.rejects(service(owner), { _tag: "StorageLimit" });
});

test("service retirement fences access during a lost stop and holds capacity through mismatched proof and overlapping retries", async (t) => {
  const { retireService } = await import("../src/services/service-retirement");
  const { app, node, transport, service, retry, run, execute } =
    await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const target = { ...app.target, environmentId: guest.environmentId };
  const retire = () => run(retireService(app.ownerId, target));
  transport.send = () => null;
  assert.equal((await retire()).pending, 1);
  assert.equal(node.vms.size, 1);
  await assert.rejects(execute("inspect"), { _tag: "ProjectUnavailable" });
  await assert.rejects(app.start(), { _tag: "ProjectUnavailable" });
  const competing = await service(randomUUID());
  assert.equal((await competing.start()).state, "waiting");
  transport.send = (command) =>
    node.attest(
      { ...command, volumeId: randomUUID() },
      { state: "stopped", cleaned: true },
    );
  assert.equal((await retire()).pending, 1);
  await retry();
  assert.equal((await competing.read())?.state, "waiting");

  const stopped = barrier();
  const reply = barrier();
  transport.send = async (command) => {
    const proof = node.execute(command);
    stopped.resolve();
    await reply.promise;
    return proof;
  };
  const cleanup = retire();
  await Promise.race([
    stopped.promise,
    cleanup.then(() => assert.fail("no stop")),
  ]);
  try {
    assert.equal(node.vms.size, 0);
    assert.equal((await retire()).pending, 1);
    await retry();
    assert.equal((await competing.read())?.state, "waiting");
  } finally {
    reply.resolve();
  }
  assert.equal((await cleanup).pending, 0);
  await retry();
  assert.equal((await competing.read())?.state, "reserved");
  assert.equal((await retire()).pending, 0);
});

test("service retirement never sends a stop for a substituted disk and the operator can finish after repair", async (t) => {
  const { retireService } = await import("../src/services/service-retirement");
  const { executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { app, node, run, scope, service, retry } = await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const retire = () =>
    run(
      retireService(app.ownerId, {
        ...app.target,
        environmentId: guest.environmentId,
      }),
    );
  const substitute = (id: string) =>
    db.query(
      `UPDATE "ResourceStarts" SET execution=jsonb_set(execution,'{volumeId}',to_jsonb($1::text))
      WHERE "requestId"=$2`,
      [id, guest.requestId],
    );
  await substitute(randomUUID());
  assert.equal((await retire()).pending, 1);
  assert.equal(node.vms.get(guest.executionId)?.volumeId, guest.volumeId);
  const other = await service(randomUUID());
  assert.equal((await other.start()).state, "waiting");
  await substitute(guest.volumeId);
  const [incident] = await run(executionIncidents(scope.ownerId));
  assert.ok(incident);
  await run(recoverExecution(scope.ownerId, incident));
  assert.equal(node.vms.size, 0);
  assert.equal((await retire()).pending, 0);
  await retry();
  assert.equal((await other.read())?.state, "reserved");
});

test("service retirement cannot redirect cleanup to a different node or signer", async (t) => {
  const { retireService } = await import("../src/services/service-retirement");
  const { app, node, scope, run } = await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const retire = () =>
    run(
      retireService(app.ownerId, {
        ...app.target,
        environmentId: guest.environmentId,
      }),
    );
  const replacement = await fixture();
  await assert.rejects(
    db.query('UPDATE "WorkloadNodes" SET "publicKey"=$1 WHERE id=$2', [
      replacement.node.publicKey,
      scope.nodeId,
    ]),
    /identity is immutable/,
  );
  const redirect = (id: string) =>
    db.query('UPDATE "ResourceStarts" SET "nodeId"=$1 WHERE "requestId"=$2', [
      id,
      guest.requestId,
    ]);
  await redirect(replacement.scope.nodeId);
  assert.equal((await retire()).pending, 1);
  assert.equal(node.vms.has(guest.executionId), true);
  await redirect(scope.nodeId);
  assert.equal((await retire()).pending, 0);
  assert.equal(node.vms.size, 0);
});

test("service retirement preserves a stop already in flight until its original receipt arrives", async (t) => {
  const { retireService } = await import("../src/services/service-retirement");
  const { app, node, run, execute, transport } = await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const retire = () =>
    run(
      retireService(app.ownerId, {
        ...app.target,
        environmentId: guest.environmentId,
      }),
    );
  const stopped = barrier();
  const reply = barrier();
  transport.send = async (command) => {
    const receipt = node.execute(command);
    stopped.resolve();
    await reply.promise;
    return receipt;
  };
  const stop = execute("stop");
  await Promise.race([
    stopped.promise,
    stop.then(() => assert.fail("no stop")),
  ]);
  try {
    assert.equal(node.vms.size, 0);
    assert.equal((await retire()).pending, 1);
    await assert.rejects(execute("stop"), { _tag: "ProjectUnavailable" });
  } finally {
    reply.resolve();
  }
  await stop;
  assert.equal((await retire()).pending, 0);
});

test("replacement retains each distinct disk across cleanup and replay", async () => {
  const { accountPlan } = await import("../src/services/account");
  const { run, service } = await fixture();
  const owner = randomUUID();
  const app = await service(owner);
  await app.start();
  const usage = async () =>
    (await run(accountPlan(owner))).capacity.persistentBytes;
  const disk = randomUUID();
  const other = randomUUID();
  await db.query(
    `UPDATE "ResourceStarts" SET state='released',
      execution=jsonb_build_object('state','stopped','retainedVolumeId',$1::text,
        'volumeId',$1::text,'production','serving','generation',1)
      WHERE "requestId"=$2`,
    [disk, app.input.requestId],
  );
  assert.equal(await usage(), 256_000_000);
  await db.query(
    `INSERT INTO "ResourceStarts"
      ("ownerId","requestId","projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,"nodeId","nodeRevision",allocation,execution)
     SELECT "ownerId",gen_random_uuid(),"projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,"nodeId","nodeRevision",allocation,
       jsonb_build_object('state','stopped','retainedVolumeId',$1::text,
        'volumeId',$1::text,'production','cancelled','generation',n)
     FROM "ResourceStarts" CROSS JOIN generate_series(2,3) n WHERE "requestId"=$2`,
    [other, app.input.requestId],
  );
  assert.equal(await usage(), 512_000_000);
  for (let index = 0; index < 5; index++) {
    await service(owner);
  }
  await assert.rejects(service(owner), { _tag: "StorageLimit" });
  assert.equal(await usage(), 1_792_000_000);
});

test("service retirement counts a detached replacement disk once against account and node storage", async () => {
  const { retireService } = await import("../src/services/service-retirement");
  const { service, refresh, retry, run } = await fixture();
  const owner = randomUUID();
  const app = await service(owner);
  assert.equal((await app.start()).state, "reserved");
  // Recovery can leave several generations with receipts for the same
  // disk, including a candidate that never became the serving version.
  const volume = randomUUID();
  const {
    rows: [request],
  } = await db.query(
    `UPDATE "ResourceStarts" SET state='released',
       execution=jsonb_build_object('state','stopped','retainedVolumeId',$1::text,
        'volumeId',$1::text,'production','cancelled')
       WHERE "requestId"=$2 RETURNING "environmentId"`,
    [volume, app.input.requestId],
  );
  await db.query(
    `INSERT INTO "ResourceStarts"
      ("ownerId","requestId","projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,"nodeId","nodeRevision",allocation,execution)
      SELECT "ownerId",$1,"projectId","environmentId","serviceId",workload,
       hardware,state,deadline,plan,"nodeId","nodeRevision",allocation,execution
      FROM "ResourceStarts" WHERE "requestId"=$2`,
    [randomUUID(), app.input.requestId],
  );
  const target = { ...app.target, environmentId: request.environmentId };
  await run(retireService(owner, target));
  await refresh({ diskAvailableBytes: 19_000_000_000 });
  const other = await service(randomUUID());
  assert.equal((await other.start()).state, "waiting");
  await refresh({ diskAvailableBytes: 19_200_000_000 });
  await retry();
  assert.equal((await other.read())?.state, "reserved");
  for (let index = 0; index < 6; index++) {
    await service(owner);
  }
  await assert.rejects(service(owner), { _tag: "StorageLimit" });
});

test("leased checks advance generations and never release a replacement on an old stop receipt", async (t) => {
  const { app, execute, node, transport } = await leasedService(t);
  const [first] = node.vms.values();
  assert.ok(first);
  assert.equal(first.generation, 1);
  assert.equal(first.leaseExpiresAt - first.issuedAt, 300_000);
  assert.equal(first.expiresAt - first.issuedAt, 120_000);
  let previous: unknown;
  transport.send = (command) => (previous = node.execute(command));
  await execute("stop");
  assert.equal((await app.read())?.state, "released");
  transport.send = (command) => node.execute(command);
  app.input.requestId = randomUUID();
  await app.start();
  await execute("start");
  const [current] = node.vms.values();
  assert.equal(current?.generation, 2);
  transport.send = () => previous;
  await execute("stop");
  assert.equal((await app.read())?.state, "recovery");
  await assert.rejects(execute("start"));
  assert.equal(node.vms.size, 1);
  transport.send = (command) => node.execute(command);
  await execute("stop");
});

test("heartbeat and renewal respect cadence, preserve the hard deadline and stop after a lost response", async (t) => {
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { app, run, node, transport, service, execute } =
    await leasedService(t);
  const [first] = node.vms.values();
  assert.ok(first);
  const initial = (await app.read())!.execution!;
  assert.equal(initial.leaseExpiresAt, first.issuedAt + 300_000);
  assert.ok(initial.heartbeatAt);
  const tick = () => run(reconcileExecutions());
  await tick();
  assert.deepEqual((await app.read())?.execution, initial);
  await delay(10_100);
  await Promise.all([tick(), tick()]);
  const beat = (await app.read())!.execution!;
  assert.ok(beat.heartbeatAt! > initial.heartbeatAt);
  assert.equal(beat.leaseExpiresAt, initial.leaseExpiresAt);
  // A manual inspection supplies fresh liveness, but must not postpone the
  // independent renewal interval, even if an owner keeps inspecting.
  await delay(16_000);
  await execute("inspect");
  await delay(4_100);
  await Promise.all([tick(), tick()]);
  const renewed = (await app.read())!.execution!;
  assert.ok(renewed.leaseExpiresAt >= initial.leaseExpiresAt + 30_000);
  assert.equal(renewed.expiresAt, initial.expiresAt);
  assert.equal(renewed.generation, first.generation);
  assert.equal(node.vms.size, 1);
  transport.send = () => null;
  await delay(10_100);
  await tick();
  assert.equal((await app.read())?.execution?.state, "unknown");
  const other = await service(randomUUID());
  assert.equal((await other.start()).state, "waiting");
  await assert.rejects(execute("start"));
  assert.equal(node.vms.size, 1);
  await other.cancel();
  transport.send = (command) => node.execute(command);
  await execute("stop");
});

test("drain withdraws placement and lets competing coordinators stop only the issued guest", async (t) => {
  const { listNodes, manageNode } =
    await import("../src/services/node-enrollment");
  const { reconcileExecutions } =
    await import("../src/services/bounded-executions");
  const { app, node, scope, run, service, refresh, execute } =
    await leasedService(t);
  await refresh({ cpuMillicores: 8000 });
  const spare = await service(randomUUID());
  assert.equal((await spare.start()).state, "reserved");
  const list = async () => (await run(listNodes(scope.ownerId)))[0]!;
  const selection = {
    id: scope.nodeId,
    revision: (await list()).revision,
    action: "drain",
  } as const;
  await assert.rejects(run(manageNode(app.ownerId, selection)));
  const claims = await Promise.allSettled([
    run(manageNode(scope.ownerId, selection)),
    run(manageNode(scope.ownerId, selection)),
  ]);
  assert.equal(
    claims.filter((claim) => claim.status === "fulfilled").length,
    1,
  );
  const draining = await list();
  assert.equal(draining.status, "Draining");
  assert.equal(draining.capacity, null);
  assert.equal(draining.reservations, 2);
  assert.equal((await app.read())?.execution?.state, "unavailable");
  await assert.rejects(execute("inspect"));
  const resume = {
    ...selection,
    action: "resume",
    revision: draining.revision,
  } as const;
  await assert.rejects(run(manageNode(scope.ownerId, resume)));
  const next = await service(randomUUID());
  assert.equal((await next.start()).reason, "host");
  await Promise.all([
    run(reconcileExecutions("cleanupOnly")),
    run(reconcileExecutions()),
  ]);
  assert.equal(node.vms.size, 0);
  assert.equal((await app.read())?.state, "released");
  assert.equal((await spare.read())?.state, "waiting");
  await spare.cancel();
  await next.cancel();
  assert.equal((await list()).status, "Drained");
  await run(manageNode(scope.ownerId, resume));
  assert.equal((await list()).capacity, null);
  await assert.rejects(run(manageNode(scope.ownerId, selection)));
});

test("a changed guest boot requires cleanup even if the old boot reports running again", async (t) => {
  const { executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { app, run, node, scope, execute } = await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const original = guest.bootId;
  guest.bootId = randomUUID();
  await execute("inspect");
  assert.equal((await app.read())?.execution?.state, "unknown");
  guest.bootId = original;
  await execute("inspect");
  assert.equal((await app.read())?.execution?.state, "unknown");
  const [incident] = await run(executionIncidents(scope.ownerId));
  assert.ok(incident);
  assert.equal(incident.reason, "Guest identity changed");
  assert.equal(node.vms.size, 1);
  await run(recoverExecution(scope.ownerId, incident));
  assert.equal(node.vms.size, 0);
  assert.equal((await app.read())?.state, "released");
});

test("partition recovery is scoped to the operator and stale fencing cannot release a different execution", async (t) => {
  const { executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { app, run, node, scope, transport, execute, service, retry } =
    await leasedService(t);
  const operator = scope.ownerId;
  const incidents = (user: string = operator) => run(executionIncidents(user));
  const partition = () => null;
  assert.deepEqual(await incidents(), []);
  transport.send = partition;
  await execute("stop");
  const [incident] = await incidents();
  assert.ok(incident);
  assert.equal(incident.reason, "Stop unconfirmed");
  assert.equal(incident.generation, 1);
  assert.deepEqual(await incidents(app.ownerId), []);
  const target = {
    executionId: incident.executionId,
    generation: incident.generation,
    sequence: incident.sequence,
  };
  await assert.rejects(run(recoverExecution(app.ownerId, target)));
  await assert.rejects(
    run(recoverExecution(operator, { ...target, generation: 2 })),
  );
  const other = await service(randomUUID());
  assert.equal((await other.start()).state, "waiting");
  const [active] = node.vms.values();
  assert.ok(active);
  transport.send = (command) => node.execute({ ...command, action: "inspect" });
  await run(recoverExecution(operator, target));
  assert.equal((await app.read())?.state, "recovery");
  assert.equal(node.vms.size, 1);
  await assert.rejects(run(recoverExecution(operator, target)));
  const [current] = await incidents();
  transport.send = (command) => node.execute(command);
  const result = await Promise.allSettled(
    [1, 2].map(() =>
      run(
        recoverExecution(operator, { ...target, sequence: current!.sequence }),
      ),
    ),
  );
  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(node.vms.size, 0);
  assert.equal((await app.read())?.state, "released");
  assert.ok((await incidents())[0]?.confirmedAt);
  await retry();
  assert.equal((await other.read())?.state, "reserved");
});

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a service stop stays exclusive through grace and confirmation, and a late receipt cannot release capacity", async (t) => {
  const { controlService, controlRelease, executionIncidents } =
    await import("../src/services/bounded-executions");
  const { app, run, node, scope, transport, service, retry, refresh } =
    await leasedService(t);
  const [guest] = node.vms.values();
  assert.ok(guest);
  const releaseId = randomUUID();
  const version = {
    id: releaseId,
    repoId: 1,
    commit: "a".repeat(40),
    sourceDigest: "f".repeat(64),
    archiveLimit: 1000000000,
    unpackedLimit: 2000000000,
    port: 3000,
    slot: "a",
    image: "sha256:" + "b".repeat(64),
  };
  // Supply an already serving production guest. Public start admission stays closed.
  await db.query(
    `UPDATE "ResourceStarts" SET release=$1,
    execution=execution || '{"stage":"ready","production":"serving"}'::jsonb ||
      jsonb_build_object('leaseExpiresAt',(execution->>'issuedAt')::bigint+180000)
    WHERE "ownerId"=$2 AND "requestId"=$3`,
    [version, app.ownerId, guest.requestId],
  );
  await bindFixtureGrant(guest.requestId);
  const command = {
    ...app.target,
    requestId: guest.requestId,
    releaseId,
    version: 0,
    operationId: randomUUID(),
    generation: guest.generation,
    action: "stop" as const,
  };
  const stop = () => run(controlService(app.ownerId, command));
  const incidents = () => run(executionIncidents(scope.ownerId));
  await assert.rejects(run(controlService(randomUUID(), command)), {
    _tag: "ProjectUnavailable",
  });
  await assert.rejects(
    run(controlService(app.ownerId, { ...command, generation: 2 })),
    { _tag: "ProjectUnavailable" },
  );
  await assert.rejects(
    run(controlService(app.ownerId, { ...command, action: "restart" })),
    { _tag: "SizeUnavailable" },
  );
  const stopped = barrier();
  const response = barrier();
  transport.send = async (scope) => {
    const proof = node.execute(scope);
    stopped.resolve();
    await response.promise;
    return proof;
  };
  const first = stop();
  await Promise.race([
    stopped.promise,
    first.then(() => assert.fail("no stop")),
  ]);
  const advance = async (ms: number) =>
    db.query(
      `UPDATE "ResourceStarts"
    SET execution=jsonb_set(execution,'{operationAt}',to_jsonb((execution->>'operationAt')::bigint-$1::bigint))
    WHERE "ownerId"=$2 AND "requestId"=$3`,
      [ms, app.ownerId, guest.requestId],
    );
  try {
    assert.equal((await stop()).operationId, command.operationId);
    await assert.rejects(
      run(
        controlService(app.ownerId, { ...command, operationId: randomUUID() }),
      ),
      { _tag: "ReviewChanged" },
    );
    await advance(31000);
    assert.deepEqual(await incidents(), []);
    await advance(30000);
    assert.equal((await incidents())[0]?.reason, "Stop unconfirmed");
  } finally {
    response.resolve();
    await first;
  }
  const other = await service(randomUUID());
  assert.equal((await other.start()).state, "waiting");
  const check = () =>
    run(
      controlRelease(app.ownerId, {
        ...app.target,
        requestId: guest.requestId,
        releaseId,
        build: false,
        intent: "service",
        action: "inspect",
      }),
    );
  transport.send = (scope) =>
    node.execute({ ...scope, volumeId: randomUUID() });
  await check();
  assert.equal((await app.read())?.state, "recovery");
  transport.send = (scope) => node.execute(scope);
  await check();
  assert.equal((await app.read())?.state, "released");
  // The guest is gone. A second service fits the CPU but its disk and the
  // retained volume together exceed four GB of available node space.
  await refresh({ diskAvailableBytes: 19_000_000_000 });
  await retry();
  assert.equal((await other.read())?.state, "waiting");
  await refresh({ diskAvailableBytes: 19_200_000_000 });
  await retry();
  assert.equal((await other.read())?.state, "reserved");

  // A retained disk still belongs to the original account even when the
  // project no longer contributes an active hardware choice.
  await db.query(
    `UPDATE "Projects" SET "resourceStatus"='inactive' WHERE id=$1`,
    [app.target.projectId],
  );
  for (let index = 0; index < 6; index++) {
    await service(app.ownerId);
  }
  await assert.rejects(service(app.ownerId), { _tag: "StorageLimit" });
});

test("an owner inspecting during operator recovery cannot discard the pending stop receipt", async (t) => {
  const { executionIncidents, recoverExecution } =
    await import("../src/services/bounded-executions");
  const { app, run, node, scope, transport, execute } = await leasedService(t);
  transport.send = () => null;
  await execute("stop");
  const [incident] = await run(executionIncidents(scope.ownerId));
  assert.ok(incident);

  const stopped = barrier();
  const reply = barrier();
  transport.send = async (command) => {
    if (command.action !== "stop") return null;
    const receipt = node.execute(command);
    stopped.resolve();
    await reply.promise;
    return receipt;
  };
  const { executionId, generation, sequence } = incident;
  const recovery = run(
    recoverExecution(scope.ownerId, { executionId, generation, sequence }),
  );
  await Promise.race([
    stopped.promise,
    recovery.then(() => assert.fail("Stop did not reach the node")),
  ]);
  try {
    assert.equal(node.vms.size, 0);
    assert.equal((await app.read())?.state, "recovery");
    await assert.rejects(execute("inspect"), { _tag: "ProjectUnavailable" });
  } finally {
    reply.resolve();
    await recovery;
  }
  assert.equal((await app.read())?.state, "released");
  assert.ok((await run(executionIncidents(scope.ownerId)))[0]?.confirmedAt);
});

test("a committed VM handoff excludes duplicate starts, stale cancellation and retirement until exact cleanup", async (t) => {
  const { scope, node, service, run, refresh, evidence } = await fixture();
  const { checkExecution } = await import("../src/services/bounded-executions");
  const owner = randomUUID();
  const app = await service(owner);
  const waiting = await service(randomUUID());
  await refresh({ cpuMillicores: 3000 });
  const execute = (action: "start" | "inspect" | "stop", user = owner) =>
    run(
      checkExecution(user, {
        ...app.target,
        requestId: app.input.requestId,
        action,
      }),
    );
  const started = barrier();
  const unblock = barrier();
  const server = createServer(async (req, res) => {
    if (node.challenge(req, res)) return;
    const command = (await json(
      req,
    )) as import("@repo/api-sdk/node-execution").ExecutionCommand;
    const reply = node.execute(command);
    if (command.action === "start") {
      started.resolve();
      await unblock.promise;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  t.after(() => {
    unblock.resolve();
    server.closeAllConnections();
    server.close();
  });
  assert.equal((await app.start()).state, "reserved");
  await assert.rejects(execute("start", randomUUID()));
  // A partial restore can roll back a node row while leaving a valid
  // signature and a reservation from a later preflight.
  await db.query('UPDATE "WorkloadNodes" SET revision=0 WHERE id=$1', [
    scope.nodeId,
  ]);
  await assert.rejects(execute("start"), { _tag: "SizeUnavailable" });
  await refresh({ cpuMillicores: 2000 });
  await assert.rejects(execute("start"));
  await refresh({ cpuMillicores: 3000 });
  evidence.profiles[0]!.passed = ["P02", "P07"];
  await assert.rejects(execute("start"));
  evidence.profiles[0]!.passed.push("P03");
  await db.query(
    `UPDATE "WorkloadNodes" SET "startedAt"=now()-interval '3 minutes',"finishedAt"=now()-interval '3 minutes' WHERE id=$1`,
    [scope.nodeId],
  );
  await assert.rejects(execute("start"));
  await refresh();
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"="includedMilliCuMs"-1 WHERE "ownerId"=$1`,
    [owner],
  );
  await assert.rejects(execute("start"));
  await db.query(
    `UPDATE "MonthlyComputeGrants" SET "usedMilliCuMs"=0 WHERE "ownerId"=$1`,
    [owner],
  );
  assert.equal(node.vms.size, 0);
  const pending = execute("start");
  await Promise.race([
    started.promise,
    pending.then(() => assert.fail("grant missing")),
  ]);
  await assert.rejects(execute("start"));
  await assert.rejects(execute("stop", randomUUID()));
  await app.cancel();
  assert.equal((await app.read())?.execution?.state, "unknown");
  assert.equal((await waiting.start()).state, "waiting");
  const { deactivateProject } =
    await import("@repo/database/access-layer/project-retirement.dal");
  await assert.rejects(
    Effect.runPromise(deactivateProject(app.input.projectId, owner)),
  );
  assert.equal(node.vms.size, 1);
  await execute("stop");
  unblock.resolve();
  await pending;
  assert.equal((await app.read())?.execution?.state, "stopped");
  assert.equal(node.vms.size, 0);
  await Effect.runPromise(deactivateProject(app.input.projectId, owner));
  assert.equal(await app.read(), null);
});

test("a build, task and hook each get a fresh guest only with exact storage evidence", async (t) => {
  const { node, service, run, evidence, scope } = await fixture();
  const { checkExecution, checkBuildExecution } =
    await import("../src/services/bounded-executions");
  const { reservePlatformWork } =
    await import("../src/services/resource-starts");
  const owner = randomUUID();
  const job = await service(owner, "job");
  const profile = evidence.profiles.find(
    (item) => item.workload === "task-attempt",
  )!;
  evidence.profiles.push(
    { ...profile, workload: "customer-hook-attempt" },
    {
      ...profile,
      workload: "build",
      profileId: "build-free",
      cpuMillicores: 1000,
      memoryBytes: 2_000_000_000,
      storageBytes: 2_000_000_000,
      passed: ["P02", "P03", "P05", "P07"],
    },
  );
  const server = createServer(async (req, res) => {
    if (node.challenge(req, res)) return;
    const scope = (await json(
      req,
    )) as import("@repo/api-sdk/node-execution").ExecutionCommand;
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(node.execute(scope)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const build = { ...job.target, requestId: randomUUID() };
  const hook = { ...job.input, hook: true, requestId: randomUUID() };
  await run(saveHardware(owner, hook));
  await job.start();
  profile.passed = ["P02", "P03"];
  await assert.rejects(
    run(checkExecution(owner, { ...job.input, action: "start" })),
  );
  profile.passed.push("P07");
  await run(reservePlatformWork(owner, build, "build"));
  await assert.rejects(
    run(checkExecution(owner, { ...build, action: "start" })),
  );
  await run(checkBuildExecution(owner, { ...build, action: "start" }));
  await run(checkExecution(owner, { ...job.input, action: "start" }));
  const [builder, task] = node.vms.values();
  assert.ok(builder && task);
  assert.notEqual(builder.bootId, task.bootId);
  await run(checkExecution(owner, { ...job.input, action: "stop" }));
  assert.equal(node.vms.size, 1);
  assert.equal((await run(requestStart(owner, hook))).state, "reserved");
  await run(checkExecution(owner, { ...hook, action: "start" }));
  const [, finalizer] = node.vms.values();
  assert.ok(finalizer);
  assert.notEqual(finalizer.credentialId, task.credentialId);
  assert.notEqual(builder.volumeId, finalizer.volumeId);
  assert.equal(finalizer.expiresAt - finalizer.issuedAt, 30000);
  assert.equal(finalizer.workload, "customer-hook-attempt");
  assert.equal(builder.workload, "build");
  assert.equal(task.workload, "task-attempt");
  await run(checkExecution(owner, { ...hook, action: "stop" }));
  await run(checkBuildExecution(owner, { ...build, action: "stop" }));
  assert.equal(node.vms.size, 0);

  const app = await service(owner);
  await app.start();
  await run(checkExecution(owner, { ...app.input, action: "start" }));
  assert.equal((await app.read())?.execution?.state, "running");
  const { manageNode } = await import("../src/services/node-enrollment");
  await run(
    manageNode(scope.ownerId, {
      id: scope.nodeId,
      action: "revoke",
      revision: 1,
    }),
  );
  const held = await app.read();
  assert.equal(held?.state, "recovery");
  assert.equal(held.execution?.state, "unavailable");
  assert.deepEqual(await app.cancel(), held);
  assert.deepEqual(await app.start(), held);
  assert.equal(node.vms.size, 1);
});
