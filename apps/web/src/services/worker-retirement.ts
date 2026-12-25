import "server-only";
import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  ExistingHosts as hosts,
  PoolMachines as machines,
  ProvisioningOperations as operations,
  ProvisioningPools as pools,
  WorkloadNodes as nodes,
  WorkerRetirements as retirements,
  ResourceStarts as starts,
  NodeOccupancy as occupancy,
} from "@repo/database/schema";
import {
  exchangeBootstrap,
  hasBootstrapRoute,
} from "@repo/api-sdk/node-bootstrap";
import { Provisioner } from "./existing-host";
import { confirmedCleanupReport } from "./bounded-executions";
import {
  Fence,
  MaasReview,
  inspectRetirement,
  maasWorker,
  retirementRoute,
} from "./maas";

class Unavailable extends Schema.TaggedError<Unavailable>()(
  "RetirementUnavailable",
  {},
) {}

const version = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const RetirementSelection = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  revision: version,
  nodeRevision: version,
  attempt: version,
  action: Schema.Literals(["retire", "check", "release", "reconcile"]),
});

type Selection = typeof RetirementSelection.Type;
type Database = Provisioner["Service"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({ try: query, catch: () => new Unavailable() }).pipe(
    Effect.uninterruptible,
  );
}

async function target(
  tx: Transaction,
  operatorId: string,
  input: Selection,
  review: unknown,
) {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const [record] = await tx
    .select({ operation: operations, host: hosts })
    .from(operations)
    .innerJoin(hosts, eq(hosts.hostId, operations.hostId))
    .where(
      and(
        eq(operations.id, input.id),
        eq(operations.state, "enrolled"),
        eq(operations.maasStage, "deployed"),
      ),
    );
  if (!record) throw new Unavailable();
  const { operation, host } = record;
  const route = retirementRoute(host, review);
  if (
    !route ||
    host.poolId !== operation.poolId ||
    host.bundleDigest !== operation.bundleDigest ||
    ((input.action === "retire" || input.action === "check") &&
      !hasBootstrapRoute(host.publicKey, host.endpoint))
  )
    throw new Unavailable();

  // Placement also locks the node before the pool. Lock the inventory row
  // before the pool because quarantine takes these two locks in that order.
  const [node] = await tx
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.id, host.nodeId),
        eq(nodes.hostId, host.hostId),
        eq(nodes.ownerId, operatorId),
        eq(nodes.publicKey, host.publicKey),
        eq(nodes.bundleDigest, host.bundleDigest),
        eq(nodes.revision, input.nodeRevision),
      ),
    )
    .for("update");
  const [machine] = await tx
    .select()
    .from(machines)
    .where(eq(machines.hostId, host.hostId))
    .for("share");
  const [pool] = await tx
    .select()
    .from(pools)
    .where(
      and(
        eq(pools.id, host.poolId),
        eq(pools.operatorId, operatorId),
        eq(pools.revision, input.revision),
      ),
    )
    .for("update");
  if (
    !node?.enrolledAt ||
    !machine ||
    machine.quarantined ||
    !pool ||
    pool.costPaise !== operation.costPaise
  )
    throw new Unavailable();

  const [retirement] = await tx
    .select()
    .from(retirements)
    .where(eq(retirements.operationId, input.id));
  // Bind the approved route and the issued assignments together while
  // placement is locked. Unissued reservations may still return to the
  // queue. Losing a guest record during a partial restore must fail closed.
  const issued = await tx
    .select({
      owner: starts.ownerId,
      request: starts.requestId,
      guest: sql<string>`${starts.execution}->>'executionId'`,
      assignment: sql<string>`${starts.execution}->>'issuedIdentity'`,
    })
    .from(starts)
    .where(
      sql`(${starts.nodeId}=${node.id} or ${starts.execution}->>'issuedNodeId'=${node.id})
      and (${starts.execution} is not null or ${starts.state}='recovery')`,
    )
    .orderBy(starts.ownerId, starts.requestId);
  const approval = createHash("sha256")
    .update(JSON.stringify({ route, issued }))
    .digest("hex");
  if (
    retirement &&
    (retirement.nodeId !== node.id ||
      retirement.approval !== approval ||
      !node.drainingAt)
  )
    throw new Unavailable();
  return { host, node, route, retirement, approval };
}

async function protectedData(tx: Transaction, nodeId: string) {
  const [stored] = await tx
    .select({ id: occupancy.id })
    .from(occupancy)
    .where(eq(occupancy.nodeId, nodeId))
    .limit(1);
  if (stored) return true;
  const [persistent] = await tx
    .select({ id: starts.requestId })
    .from(starts)
    .where(
      sql`
    (${starts.nodeId}=${nodeId} or ${starts.execution}->>'issuedNodeId'=${nodeId}
      or ${starts.release}->'resume'->>'nodeId'=${nodeId})
    and (${starts.workload} in ('database','maintenance') or ${starts.execution}->>'retainedVolumeId' is not null
      or (${starts.workload} in ('frontend','backend') and ${starts.release}->>'image' is not null)
      or ${starts.release}->'resume' is not null)`,
    )
    .limit(1);
  return !!persistent;
}

type Retirement = typeof retirements.$inferSelect;
type Node = typeof nodes.$inferSelect;
type Target = Awaited<ReturnType<typeof target>>;

async function blocker(tx: Transaction, node: Node) {
  if (await protectedData(tx, node.id)) return "data";
  // Revalidate the signed journal for every issued assignment. Include
  // conflicting pins, even when the current assignment points elsewhere.
  const assignments = await tx.select().from(starts).where(sql`
    (${starts.nodeId}=${node.id} or ${starts.execution}->>'issuedNodeId'=${node.id})
    and (${starts.state} in ('reserved','recovery') or ${starts.execution} is not null)`);
  for (const row of assignments) {
    if (
      row.state !== "released" ||
      row.execution?.issuedNodeId !== node.id ||
      !confirmedCleanupReport(row, node)
    )
      return "reservations";
  }
  return null;
}

const checking = sql<boolean>`${retirements.checkingAt} between clock_timestamp()-interval '60 seconds' and clock_timestamp()`;

function claimId(input: Selection) {
  return and(
    eq(retirements.operationId, input.id),
    eq(retirements.attempt, input.attempt + 1),
    checking,
  );
}

type Advance = (
  stage: Retirement["stage"],
  changes: Partial<typeof retirements.$inferInsert>,
) => Effect.Effect<void, Unavailable>;

function cleanDisk(proof: typeof Fence.Type) {
  // A complete independent read of the single approved fake disk. Both the
  // length and the digest must agree even if a peer reports zero nonzero bytes.
  const scan = proof.scan;
  return (
    proof.identityRemoved &&
    scan &&
    scan.bytesRead === proof.diskBytes &&
    scan.nonzeroBytes === 0 &&
    !scan.canaryPresent &&
    scan.sha256 ===
      createHash("sha256").update(Buffer.alloc(proof.diskBytes)).digest("hex")
  );
}

function noRelease(
  proof: Effect.Success<ReturnType<typeof inspectRetirement>>,
) {
  return (
    !proof.releaseCommand &&
    !proof.releaseOperation &&
    !proof.releasedRetirement
  );
}

const releaseWorker = Effect.fn("releaseWorker")(function* (
  current: Target,
  retirement: Retirement,
  advance: Advance,
) {
  const { host, route, node } = current;
  const { operationId, id, stage } = retirement;
  const worker = maasWorker(route, host, node.ownerId, operationId);
  const original = yield* Schema.decodeUnknownEffect(Fence)(retirement.fence);
  const observe = Effect.fnUntraced(function* () {
    const before = yield* worker.inspect();
    const proof = yield* inspectRetirement(
      route,
      host,
      node.ownerId,
      operationId,
      id,
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Fence)));
    if (proof.fenceId !== original.fenceId) return yield* new Unavailable();
    // The scan may take time. Never carry an earlier owner, disk identity or
    // rejection across that interval without checking both inventory views.
    const inventory = yield* worker.inspect();
    if (
      before.status !== inventory.status ||
      before.rejectedCommand !== inventory.rejectedCommand
    )
      return yield* new Unavailable();
    return { inventory, proof };
  });
  let { inventory, proof } = yield* observe();
  if (!cleanDisk(proof)) return "disk" as const;
  let command = retirement.commandId;
  const sanitized =
    stage === "revoked"
      ? proof
      : yield* Schema.decodeUnknownEffect(Fence)(retirement.sanitization);
  if (proof.scan?.id !== sanitized.scan?.id) return "disk" as const;
  // The access peer must attest that this exact previous command was
  // rejected without effect and cannot arrive later. Silence is ambiguous.
  const rejected = command !== null && inventory.rejectedCommand === command;
  if (stage === "revoked" || rejected) {
    if (inventory.status !== "Deployed" || !noRelease(proof))
      return yield* new Unavailable();
    command = randomUUID();
    yield* advance(stage, {
      stage: "releasing",
      sanitization: rejected ? undefined : proof,
      commandId: command,
    });
    if (!(yield* worker.release(id, command))) return "outcome" as const;
    const after = yield* observe();
    inventory = after.inventory;
    proof = after.proof;
  }
  if (
    !command ||
    inventory.status !== "Ready" ||
    inventory.rejectedCommand === command ||
    !cleanDisk(proof) ||
    proof.scan?.id !== sanitized.scan?.id ||
    proof.releaseOperation !== operationId ||
    proof.releasedRetirement !== id ||
    proof.releaseCommand !== command
  )
    return "outcome" as const;
  yield* advance("releasing", {
    stage: "released",
    release: proof,
    checkingAt: null,
  });
  return null;
});

const reconcile = Effect.fn("reconcileRetirement")(function* (
  current: Target,
  retirement: Retirement,
  advance: Advance,
) {
  const { host, route, node } = current;
  const { operationId, id, stage } = retirement;
  if (stage === "revoked" || stage === "releasing")
    return yield* releaseWorker(current, retirement, advance);
  const operatorId = node.ownerId;
  const worker = maasWorker(route, host, operatorId, operationId);
  const inventory = yield* worker.inspect();
  if (inventory.status !== "Deployed") return yield* new Unavailable();
  const fence = yield* inspectRetirement(
    route,
    host,
    operatorId,
    operationId,
    id,
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Fence)));
  if (!noRelease(fence)) return yield* new Unavailable();
  if (stage === "draining") {
    if (fence.identityRemoved) return yield* new Unavailable();
    // Commit the independent fence before withdrawing the manager identity.
    yield* advance(stage, { stage: "fenced", fence });
  } else {
    const prior = yield* Schema.decodeUnknownEffect(Fence)(retirement.fence);
    if (fence.fenceId !== prior.fenceId) return yield* new Unavailable();
  }
  const inspect = (action: "inspect" | "cleanup") =>
    exchangeBootstrap(
      {
        poolId: host.poolId,
        hostId: host.hostId,
        nodeId: host.nodeId,
        ownerId: operatorId,
        bundleDigest: host.bundleDigest,
        template: host.template,
        operationId,
        challenge: randomUUID(),
        action,
      },
      host.publicKey,
      host.endpoint,
    );
  let identity = yield* inspect("inspect");
  if ((identity === "cleaned") !== fence.identityRemoved)
    return yield* new Unavailable();
  if (identity === "prepared") {
    if ((yield* worker.inspect()).status !== "Deployed")
      return yield* new Unavailable();
    yield* advance("fenced", { problem: "identity" });
    identity = yield* inspect("cleanup");
  }
  if (identity !== "cleaned") return "identity" as const;
  const removed = yield* inspectRetirement(
    route,
    host,
    operatorId,
    operationId,
    id,
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Fence)));
  if (
    !removed.identityRemoved ||
    !noRelease(removed) ||
    removed.fenceId !== fence.fenceId ||
    (yield* worker.inspect()).status !== "Deployed"
  )
    return yield* new Unavailable();
  yield* advance("fenced", {
    stage: "revoked",
    problem: null,
    checkingAt: null,
  });
  return null;
});

const checkRetirement = Effect.fn("checkRetirement")(function* (
  database: Database,
  operatorId: string,
  input: Selection,
  review: unknown,
  verify: Effect.Effect<boolean>,
) {
  const locked = (tx: Transaction) => target(tx, operatorId, input, review);
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const claim = yield* persist(() =>
        database.transaction(async (tx) => {
          const current = await locked(tx);
          const { node, retirement } = current;
          if (
            !retirement ||
            retirement.attempt !== input.attempt ||
            retirement.stage === "released"
          )
            throw new Unavailable();
          const action =
            retirement.stage === "revoked"
              ? "release"
              : retirement.stage === "releasing"
                ? "reconcile"
                : "check";
          if (
            input.action !== action ||
            !!node.revokedAt !== (action !== "check")
          )
            throw new Unavailable();
          const problem = await blocker(tx, node);
          const [saved] = await tx
            .update(retirements)
            .set({
              attempt: input.attempt + 1,
              checkingAt: problem ? null : sql`clock_timestamp()`,
              problem,
            })
            .where(
              and(
                eq(retirements.id, retirement.id),
                sql`(${retirements.checkingAt} is null or ${retirements.checkingAt}<clock_timestamp()-interval '60 seconds')`,
              ),
            )
            .returning();
          if (!saved) throw new Unavailable();
          return { current, saved };
        }),
      );
      if (claim.saved.problem) return;
      const advance: Advance = Effect.fnUntraced(function* (
        stage: Retirement["stage"],
        changes: Partial<typeof retirements.$inferInsert>,
      ) {
        // Verification can expire during the independent inventory checks.
        if (!(yield* verify)) return yield* new Unavailable();
        yield* persist(() =>
          database.transaction(async (tx) => {
            const { node, retirement } = await locked(tx);
            if (
              !retirement ||
              !!node.revokedAt !== !!claim.current.node.revokedAt ||
              (await blocker(tx, node))
            )
              throw new Unavailable();
            const [updated] = await tx
              .update(retirements)
              .set({
                ...changes,
                releasedAt:
                  changes.stage === "released"
                    ? sql`clock_timestamp()`
                    : undefined,
              })
              .where(and(claimId(input), eq(retirements.stage, stage)))
              .returning({ id: retirements.id });
            if (!updated) throw new Unavailable();
            if (changes.stage === "revoked") {
              await tx
                .update(nodes)
                .set({
                  revokedAt: sql`clock_timestamp()`,
                  revision: node.revision + 1,
                })
                .where(eq(nodes.id, node.id));
            }
          }),
        );
      });
      const problem = yield* restore(
        reconcile(claim.current, claim.saved, advance),
      ).pipe(
        // A release may have reached the controller. Keep its durable stage and
        // make this attempt available for a fresh inventory check.
        Effect.onInterrupt(() =>
          persist(() =>
            database
              .update(retirements)
              .set({ checkingAt: null })
              .where(claimId(input)),
          ).pipe(Effect.ignore),
        ),
        Effect.catch(() => Effect.succeed("evidence" as const)),
      );
      if (problem) {
        yield* persist(() =>
          database
            .update(retirements)
            .set({ problem, checkingAt: null })
            .where(claimId(input)),
        );
      }
    }),
  );
});

export const retireWorker = Effect.fn("retireWorker")(
  function* (
    operatorId: string,
    input: Selection,
    verify: Effect.Effect<boolean>,
  ) {
    const database = yield* Provisioner;
    const review = yield* MaasReview;
    if (!(yield* verify)) return yield* new Unavailable();
    if (input.action !== "retire")
      return yield* checkRetirement(
        database,
        operatorId,
        input,
        review,
        verify,
      );
    const begin = async (tx: Transaction) => {
      const current = await target(tx, operatorId, input, review);
      if (
        current.retirement ||
        current.node.revokedAt ||
        input.attempt !== 0 ||
        (await protectedData(tx, current.node.id))
      )
        throw new Unavailable();
      return current;
    };
    const { route, host } = yield* persist(() => database.transaction(begin));
    const worker = maasWorker(route, host, operatorId, input.id);
    if ((yield* worker.inspect()).status !== "Deployed")
      return yield* new Unavailable();
    const id = randomUUID();
    const observed = yield* inspectRetirement(
      route,
      host,
      operatorId,
      input.id,
      id,
    );
    if (
      observed.identityRemoved ||
      !noRelease(observed) ||
      (yield* worker.inspect()).status !== "Deployed"
    )
      return yield* new Unavailable();
    if (!(yield* verify)) return yield* new Unavailable();
    yield* persist(() =>
      database.transaction(async (tx) => {
        const { node, approval } = await begin(tx);
        await tx
          .update(nodes)
          .set({
            drainingAt: sql`clock_timestamp()`,
            revision: node.revision + 1,
            startedAt: null,
            finishedAt: null,
            challenge: null,
            receipt: null,
            action: null,
          })
          .where(eq(nodes.id, node.id));
        await tx
          .insert(retirements)
          .values({ id, operationId: input.id, nodeId: node.id, approval });
      }),
    );
  },
  Effect.provide(Provisioner.layer),
  Effect.mapError(() => new Unavailable()),
);
