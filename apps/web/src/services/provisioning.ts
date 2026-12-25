import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  eq,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from "@repo/database/drizzle-orm";
import {
  ExistingHosts as hosts,
  ProvisioningPools as pools,
  PoolMachines as machines,
  ProvisioningOperations as operations,
  WorkloadNodes as nodes,
  WorkerRetirements as retirements,
  ResourceStarts as starts,
  Projects,
  ProjectServices,
} from "@repo/database/schema";
import { catalog } from "./platform-catalog";
import { approvedMaasRoute, MaasReview } from "./maas";

class PolicyUnavailable extends Schema.TaggedError<PolicyUnavailable>()(
  "PolicyUnavailable",
  {},
) {}

const maxNodes = catalog.admissionDefaults.maxNodesPerEnabledPool;
export const PoolEdit = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  enabled: Schema.Boolean,
  maxNodes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: maxNodes }),
  ),
  budgetPaise: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 }),
  ),
  costApproved: Schema.Boolean,
});

export const savePool = Effect.fn("savePool")(function* (
  operatorId: string,
  edit: typeof PoolEdit.Type,
) {
  const { id, revision, ...policy } = edit;
  yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const [pool] = await tx
          .select()
          .from(pools)
          .where(
            and(
              eq(pools.id, id),
              eq(pools.operatorId, operatorId),
              eq(pools.revision, revision),
            ),
          )
          .for("update");
        if (!pool) throw new PolicyUnavailable();
        const usage = await inventory(tx, id);
        if (
          policy.enabled &&
          (policy.maxNodes < usage.heldNodes ||
            policy.budgetPaise < usage.heldPaise)
        )
          throw new PolicyUnavailable();

        // Only unissued plans can be withdrawn. An adapter must persist
        // uncertainty before sending any command, even on a free machine.
        if (!policy.enabled || (pool.costPaise > 0 && !policy.costApproved)) {
          await tx
            .delete(operations)
            .where(
              and(eq(operations.poolId, id), eq(operations.state, "pending")),
            );
        }
        await tx
          .update(pools)
          .set({
            ...policy,
            revision: revision + 1,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(eq(pools.id, id));
      }),
    catch: () => new PolicyUnavailable(),
  });
});

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

export const checkingHost = sql<boolean>`${operations.checkingAt} > clock_timestamp() - interval '60 seconds'`;

export async function inventory(
  tx: Transaction,
  poolId: string,
  review?: unknown,
) {
  const rows = await tx
    .select({
      machine: machines,
      nodeId: nodes.id,
      nodeRevision: nodes.revision,
      retirement: {
        id: retirements.id,
        attempt: retirements.attempt,
        stage: retirements.stage,
        problem: retirements.problem,
        releasedAt: retirements.releasedAt,
        verifiedBytes: sql<
          number | null
        >`(${retirements.sanitization}->'scan'->>'bytesRead')::integer`,
        checking: sql<boolean>`${retirements.checkingAt} > clock_timestamp() - interval '60 seconds'`,
      },
      revokedAt: nodes.revokedAt,
      drainingAt: nodes.drainingAt,
      operation: operations,
      hostName: hosts.name,
      controllerId: hosts.maasControllerId,
      busy: checkingHost,
      waiting: sql<boolean>`${starts.state} = 'waiting' and ${starts.reason} = 'host'
        and ${starts.deadline} > clock_timestamp()`,
    })
    .from(machines)
    .leftJoin(nodes, eq(nodes.hostId, machines.hostId))
    .leftJoin(operations, eq(operations.hostId, machines.hostId))
    .leftJoin(retirements, eq(retirements.operationId, operations.id))
    .leftJoin(hosts, eq(hosts.hostId, machines.hostId))
    .leftJoin(
      starts,
      and(
        eq(starts.ownerId, operations.ownerId),
        eq(starts.requestId, operations.requestId),
      ),
    )
    .where(eq(machines.poolId, poolId))
    .orderBy(machines.hostId);
  let heldNodes = 0;
  let heldPaise = 0;
  let pending = 0;
  let uncertain = 0;
  const available = [];
  const existingHosts = [];
  for (const row of rows) {
    const { machine, nodeId, operation, hostName, busy, waiting } = row;
    const route = row.controllerId
      ? approvedMaasRoute(poolId, row.controllerId, review)
      : undefined;
    const approved = !row.controllerId || !!route;
    if (nodeId || operation) {
      // A release returns a slot, never the historical price or the identity.
      if (row.retirement?.stage !== "released") heldNodes++;
    } else if (!machine.quarantined && approved) available.push(machine);
    if (operation) {
      if (hostName) {
        const { id, attempt, state, cleanupRequested, preflightFailed } =
          operation;
        existingHosts.push({
          id,
          attempt,
          state,
          cleanupRequested,
          preflightFailed,
          maas: !!row.controllerId,
          maasStage: operation.maasStage,
          maasBlocked: operation.maasBlocked || !approved,
          name: hostName,
          nodeId,
          retirement: row.retirement,
          nodeRevision: row.nodeRevision,
          canRetire:
            state === "enrolled" &&
            !machine.quarantined &&
            route?.retirement?.hostId === machine.hostId &&
            route.retirement.nodeId === nodeId &&
            (!!row.retirement || !row.revokedAt),
          revoked: !!row.revokedAt,
          draining: !!row.drainingAt,
          checking: state === "uncertain" && !!busy,
          eligible: !!waiting && !machine.quarantined && !nodeId && approved,
        });
      }
      heldPaise += operation.costPaise;
      if (operation.state === "pending") pending++;
      else if (operation.state === "uncertain") uncertain++;
    }
  }
  return { heldNodes, heldPaise, pending, uncertain, available, existingHosts };
}

export const listPools = Effect.fn("listPools")(function* (operatorId: string) {
  const review = yield* MaasReview;
  return yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const registered = await tx
          .select()
          .from(pools)
          .where(eq(pools.operatorId, operatorId))
          .orderBy(pools.name);
        const summaries = [];
        for (const pool of registered) {
          const { available, ...usage } = await inventory(tx, pool.id, review);
          summaries.push({ ...pool, ...usage, available: available.length });
        }
        return summaries;
      }),
    catch: () => new PolicyUnavailable(),
  });
});

type Pin = { hostId: string; bundleDigest: string };

// The caller holds the service request and account locks. Select only
// independently measured machines, never a host supplied by a customer.
export async function planMachine(
  tx: Transaction,
  request: typeof starts.$inferSelect,
  pins: Pin[],
  periodGuard: SQL | undefined,
) {
  const [prior] = await tx
    .select()
    .from(operations)
    .where(
      and(
        eq(operations.ownerId, request.ownerId),
        eq(operations.requestId, request.requestId),
      ),
    );
  const matches = (candidate: Pin) =>
    pins.some(
      (pin) =>
        pin.hostId === candidate.hostId &&
        pin.bundleDigest === candidate.bundleDigest,
    );
  if (prior && prior.state !== "pending") return prior.state === "uncertain";
  if (prior && matches(prior)) return true;
  const eligible = tx
    .select({ poolId: machines.poolId })
    .from(machines)
    .where(
      inArray(
        machines.hostId,
        pins.map((item) => item.hostId),
      ),
    );
  const policies = await tx
    .select()
    .from(pools)
    .where(
      or(
        and(eq(pools.enabled, true), inArray(pools.id, eligible)),
        prior ? eq(pools.id, prior.poolId) : undefined,
      ),
    )
    .orderBy(pools.id)
    .for("update");
  if (prior) {
    // Policy edits lock pools before withdrawing pending work. Keep the
    // same order when a machine's measurement has been withdrawn.
    await tx
      .delete(operations)
      .where(and(eq(operations.id, prior.id), eq(operations.state, "pending")));
  }
  for (const pool of policies) {
    if (!pool.enabled || (pool.costPaise > 0 && !pool.costApproved)) continue;
    // Read after acquiring the pool lock. A racing worker may have
    // committed a hold while this transaction waited for that lock.
    const usage = await inventory(tx, pool.id);
    if (
      usage.heldNodes >= pool.maxNodes ||
      usage.heldPaise + pool.costPaise > pool.budgetPaise
    )
      continue;
    const machine = usage.available.find(matches);
    if (!machine) continue;
    // The inventory quarantine trigger takes the same pool lock and
    // withdraws unissued plans. The planner never writes inventory.
    const inserted = await tx.execute(sql`
      insert into ${operations} ("ownerId","requestId","poolId","hostId","bundleDigest",revision,"costPaise")
      select ${starts.ownerId},${starts.requestId},${pool.id},${machine.hostId},${machine.bundleDigest},${pool.revision},${pool.costPaise}
      from ${starts}
      where ${starts.ownerId}=${request.ownerId} and ${starts.requestId}=${request.requestId}
        and ${starts.state}='waiting' and ${starts.reason}='host'
        and ${starts.deadline}>clock_timestamp() and ${periodGuard}
      on conflict do nothing
      returning id
    `);
    return inserted.rows.length === 1;
  }
  return false;
}

// Read-only reconciliation input for adapters. No claim, grant,
// enrollment or advertised capacity is created by reading this list.
export const provisioningHandoff = Effect.fn("provisioningHandoff")(function* (
  operatorId: string,
  poolId: string,
) {
  return yield* Effect.tryPromise({
    try: () =>
      database
        .select({
          id: operations.id,
          hostId: operations.hostId,
          bundleDigest: operations.bundleDigest,
          revision: operations.revision,
          costPaise: operations.costPaise,
          state: operations.state,
        })
        .from(operations)
        .innerJoin(pools, eq(operations.poolId, pools.id))
        .innerJoin(machines, eq(machines.hostId, operations.hostId))
        .innerJoin(
          starts,
          and(
            eq(starts.ownerId, operations.ownerId),
            eq(starts.requestId, operations.requestId),
          ),
        )
        .innerJoin(Projects, eq(Projects.id, starts.projectId))
        .innerJoin(ProjectServices, eq(ProjectServices.id, starts.serviceId))
        .leftJoin(nodes, eq(nodes.hostId, operations.hostId))
        .where(
          and(
            eq(pools.operatorId, operatorId),
            eq(pools.id, poolId),
            // Unknown outcomes always require reconciliation, even after
            // cancellation, loss of ownership or withdrawal of approval.
            or(
              eq(operations.state, "uncertain"),
              and(
                eq(operations.state, "pending"),
                eq(pools.enabled, true),
                eq(pools.costPaise, operations.costPaise),
                or(eq(pools.costPaise, 0), eq(pools.costApproved, true)),
                eq(machines.quarantined, false),
                isNull(nodes.id),
                eq(starts.state, "waiting"),
                eq(starts.reason, "host"),
                sql`${starts.deadline}>clock_timestamp()`,
                eq(Projects.resourceStatus, "active"),
                eq(Projects.userId, starts.ownerId),
                eq(Projects.productionEnvironmentId, starts.environmentId),
                eq(ProjectServices.projectId, Projects.id),
                eq(ProjectServices.createdBy, starts.ownerId),
                isNull(ProjectServices.retirement),
              ),
            ),
          ),
        )
        .orderBy(operations.id),
    catch: () => new PolicyUnavailable(),
  });
});
