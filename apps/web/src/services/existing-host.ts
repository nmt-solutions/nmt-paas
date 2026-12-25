import "server-only";
import { randomUUID } from "node:crypto";
import { controlPool } from "@repo/database/access-layer/control-plane";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { databaseFor } from "@repo/database/access-layer/connection";
import { and, eq, or, sql, isNull } from "@repo/database/drizzle-orm";
import {
  ExistingHosts as hosts,
  PoolMachines as machines,
  ProvisioningOperations as operations,
  ProvisioningPools as pools,
  WorkloadNodes as nodes,
} from "@repo/database/schema";
import {
  exchangeBootstrap,
  hasBootstrapRoute,
} from "@repo/api-sdk/node-bootstrap";
import {
  requestPreflight,
  verifyPreflight,
} from "@repo/api-sdk/node-preflight";
import { RuntimeEvidence } from "./hardware-profiles";
import { capacity, preflightFailure } from "./node-enrollment";
import { checkingHost as checking, inventory } from "./provisioning";
import { lockMachineDemand } from "./resource-starts";
import {
  approvedMaasRoute,
  MaasReview,
  maasWorker,
  provisionMaas,
  type MaasStage,
} from "./maas";

class HostUnavailable extends Schema.TaggedError<HostUnavailable>()(
  "HostUnavailable",
  {},
) {}

const version = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const HostSelection = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  revision: version,
  attempt: version,
  action: Schema.Literals([
    "add",
    "reconcile",
    "cleanup",
    "provision",
    "check-maas",
  ]),
});
type Selection = typeof HostSelection.Type;
type Host = typeof hosts.$inferSelect;
type Database = ReturnType<typeof databaseFor>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

// Keep authority to issue plans and insert verified nodes off the ordinary
// console connection. A missing provisioner connection fails this action only.
export class Provisioner extends Context.Service<Provisioner, Database>()(
  "web/services/ExistingHostProvisioner",
) {
  static readonly layer = Layer.effect(
    Provisioner,
    Effect.gen(function* () {
      const connectionString = process.env.PROVISIONER_DATABASE_URL;
      if (
        !connectionString?.startsWith("postgresql://") &&
        !connectionString?.startsWith("postgres://")
      )
        return yield* new HostUnavailable();
      const pool = yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            controlPool({
              connectionString,
              max: 1,
              connectionTimeoutMillis: 5000,
            }),
          catch: () => new HostUnavailable(),
        }),
        (client) => persist(() => client.end()).pipe(Effect.ignore),
      );
      return databaseFor(pool);
    }),
  );
}

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new HostUnavailable(),
  }).pipe(Effect.uninterruptible);
}

function current(input: Selection) {
  return and(
    eq(operations.id, input.id),
    eq(operations.attempt, input.attempt + 1),
    eq(operations.state, "uncertain"),
    checking,
  );
}

// All stages use the original operation. A timed-out worker cannot publish
// after a replacement claim or switch an outstanding cleanup back to "add".
async function authorized<A>(
  database: Database,
  operatorId: string,
  input: Selection,
  evidence: unknown,
  initial: boolean,
  commit: (tx: Transaction, host: Host) => Promise<A>,
) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    const [target] = await tx
      .select({ operation: operations, host: hosts })
      .from(operations)
      .innerJoin(pools, eq(pools.id, operations.poolId))
      .innerJoin(hosts, eq(hosts.hostId, operations.hostId))
      .where(
        and(eq(operations.id, input.id), eq(pools.operatorId, operatorId)),
      );
    if (!target) throw new HostUnavailable();
    const { operation, host } = target;
    const maas = input.action === "provision" || input.action === "check-maas";
    if (maas !== !!host.maasSystemId) throw new HostUnavailable();
    const cleanup = input.action === "cleanup";
    const demand = cleanup
      ? undefined
      : await lockMachineDemand(tx, operation, evidence);
    const [pool] = await tx
      .select()
      .from(pools)
      .where(
        and(eq(pools.id, operation.poolId), eq(pools.operatorId, operatorId)),
      )
      .for("update");
    if (
      !pool ||
      pool.revision !== input.revision ||
      pool.costPaise !== operation.costPaise
    )
      throw new HostUnavailable();

    const [machine] = await tx
      .select()
      .from(machines)
      .where(
        and(
          eq(machines.poolId, pool.id),
          eq(machines.hostId, host.hostId),
          eq(machines.bundleDigest, host.bundleDigest),
        ),
      );
    if (
      !machine ||
      host.poolId !== pool.id ||
      host.bundleDigest !== operation.bundleDigest ||
      !hasBootstrapRoute(host.publicKey, host.endpoint)
    )
      throw new HostUnavailable();
    const [registered] = await tx
      .select({ id: nodes.id })
      .from(nodes)
      .where(
        or(
          eq(nodes.id, host.nodeId),
          eq(nodes.hostId, host.hostId),
          eq(nodes.publicKey, host.publicKey),
        ),
      );
    if (registered) throw new HostUnavailable();

    if (!cleanup) {
      const usage = await inventory(tx, pool.id);
      if (
        !pool.enabled ||
        machine.quarantined ||
        (pool.costPaise > 0 && !pool.costApproved) ||
        usage.heldNodes > pool.maxNodes ||
        usage.heldPaise > pool.budgetPaise
      )
        throw new HostUnavailable();
    }
    const eligible = initial
      ? and(
          eq(operations.id, input.id),
          eq(operations.attempt, input.attempt),
          eq(
            operations.state,
            input.action === "add" || input.action === "provision"
              ? "pending"
              : "uncertain",
          ),
          or(isNull(operations.checkingAt), sql`not (${checking})`),
        )
      : current(input);
    const [locked] = await tx
      .select({ id: operations.id })
      .from(operations)
      .where(
        and(
          eligible,
          demand,
          cleanup ? undefined : eq(operations.cleanupRequested, false),
        ),
      )
      .for("update");
    if (!locked) throw new HostUnavailable();
    return commit(tx, host);
  });
}

export const manageExistingHost = Effect.fn("manageExistingHost")(function* (
  operatorId: string,
  input: Selection,
) {
  const database = yield* Provisioner;
  const evidence = yield* RuntimeEvidence;
  const cleanup = input.action === "cleanup";
  const review = yield* MaasReview;
  // Only the successful claimant can clear this attempt's busy indicator.
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const claim = yield* persist(() =>
        authorized(
          database,
          operatorId,
          input,
          evidence,
          true,
          async (tx, approval) => {
            const route = approval.maasControllerId
              ? approvedMaasRoute(
                  approval.poolId,
                  approval.maasControllerId,
                  review,
                )
              : undefined;
            if (approval.maasControllerId && !route)
              throw new HostUnavailable();
            // Commit uncertainty before any network access, including inspection.
            const [claimed] = await tx
              .update(operations)
              .set({
                state: "uncertain",
                checkingAt: sql`clock_timestamp()`,
                attempt: input.attempt + 1,
                cleanupRequested: cleanup,
                preflightFailed: false,
                maasBlocked: false,
              })
              .where(eq(operations.id, input.id))
              .returning({
                stage: operations.maasStage,
                command: operations.maasCommandId,
              });
            if (!claimed) throw new HostUnavailable();
            const worker = route
              ? maasWorker(route, approval, operatorId, input.id)
              : undefined;
            return { host: approval, ...claimed, worker };
          },
        ),
      );
      yield* restore(reconcileHost(operatorId, input, evidence, claim)).pipe(
        Effect.catchTag("InventoryUnavailable", () =>
          persist(() =>
            database
              .update(operations)
              .set({ checkingAt: null, maasBlocked: true })
              .where(current(input)),
          ),
        ),
        // A rejected recheck can make cleanup the only remaining action.
        // Clear this attempt's busy indicator without releasing the hold.
        Effect.onError(() =>
          finishAttempt(database, input).pipe(Effect.ignore),
        ),
      );
    }),
  );
}, Effect.provide(Provisioner.layer));

function finishAttempt(
  database: Database,
  input: Selection,
  preflightFailed = false,
) {
  return persist(() =>
    database
      .update(operations)
      .set({ checkingAt: null, preflightFailed })
      .where(current(input)),
  );
}

const reconcileHost = Effect.fn("reconcileHost")(function* (
  operatorId: string,
  input: Selection,
  evidence: unknown,
  claim: {
    host: Host;
    worker: ReturnType<typeof maasWorker> | undefined;
    stage: MaasStage | null;
    command: string | null;
  },
) {
  const { host, worker, stage, command } = claim;
  const database = yield* Provisioner;
  const cleanup = input.action === "cleanup";
  const {
    nodeId,
    hostId,
    poolId,
    bundleDigest,
    template,
    publicKey,
    endpoint,
  } = host;
  const identity = { nodeId, hostId, ownerId: operatorId };
  const exchange = (action: "inspect" | "prepare" | "cleanup") =>
    exchangeBootstrap(
      {
        ...identity,
        poolId,
        bundleDigest,
        template,
        action,
        operationId: input.id,
        challenge: randomUUID(),
      },
      publicKey,
      endpoint,
    );

  const recheck = (maasStage?: MaasStage, maasCommandId?: string) =>
    persist(() =>
      authorized(database, operatorId, input, evidence, false, async (tx) => {
        if (!maasStage) return;
        const [saved] = await tx
          .update(operations)
          .set({ maasStage, maasCommandId, checkingAt: sql`clock_timestamp()` })
          .where(current(input))
          .returning({ id: operations.id });
        if (!saved) throw new HostUnavailable();
      }),
    );
  if (worker && !(yield* provisionMaas(worker, stage, command, recheck))) {
    yield* finishAttempt(database, input);
    return;
  }
  let state = yield* exchange("inspect");
  if (!state) {
    yield* finishAttempt(database, input);
    return;
  }
  if (state === "absent" || (cleanup && state === "prepared")) {
    yield* recheck();
    state = yield* exchange(cleanup ? "cleanup" : "prepare");
  }
  if (state === "cleaned" && !worker) {
    yield* persist(() =>
      database
        .update(operations)
        .set({ state: "cleaned", checkingAt: null })
        .where(current(input)),
    );
    return;
  }
  if (cleanup || state !== "prepared") {
    yield* finishAttempt(database, input);
    return;
  }

  const scope = {
    ...identity,
    action: "enroll" as const,
    challenge: randomUUID(),
  };
  yield* persist(() =>
    authorized(database, operatorId, input, evidence, false, async (tx) => {
      await tx
        .update(operations)
        .set({ checkingAt: sql`clock_timestamp()` })
        .where(current(input));
    }),
  );
  const receipt = yield* requestPreflight(scope, publicKey, endpoint);
  const verified = yield* verifyPreflight(scope, publicKey, receipt);
  if (
    !verified ||
    preflightFailure(verified.evidence, bundleDigest) ||
    !capacity(verified.evidence)
  ) {
    yield* finishAttempt(database, input, true);
    return;
  }
  if (worker && (yield* worker.inspect()).status !== "Deployed")
    return yield* new HostUnavailable();
  yield* persist(() =>
    authorized(database, operatorId, input, evidence, false, async (tx) => {
      // The node and its evidence become visible together. There is never a
      // partially registered identity that manual enrollment can bypass.
      const [result] = await tx
        .update(operations)
        .set({ state: "enrolled" })
        .where(
          and(
            current(input),
            sql`${operations.checkingAt} between clock_timestamp() - interval '20 seconds' and clock_timestamp()`,
          ),
        )
        .returning({ startedAt: operations.checkingAt });
      if (!result?.startedAt) throw new HostUnavailable();
      await tx.insert(nodes).values({
        id: nodeId,
        name: host.name,
        ownerId: operatorId,
        hostId,
        publicKey,
        bundleDigest,
        revision: 1,
        action: scope.action,
        challenge: scope.challenge,
        receipt,
        startedAt: result.startedAt,
        finishedAt: sql`clock_timestamp()`,
        enrolledAt: sql`clock_timestamp()`,
      });
    }),
  );
});
