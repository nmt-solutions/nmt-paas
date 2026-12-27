import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import {
  and,
  eq,
  isNull,
  isNotNull,
  or,
  sql,
} from "@repo/database/drizzle-orm";
import {
  WorkloadNodes as nodes,
  WorkerRetirements as retirements,
  ResourceStarts as starts,
} from "@repo/database/schema";
import {
  requestPreflight,
  verifyPreflight,
  type NodeEvidence,
} from "@repo/api-sdk/node-preflight";
import { catalog } from "./platform-catalog";

export class NodeUnavailable extends Schema.TaggedError<NodeUnavailable>()(
  "NodeUnavailable",
  {},
) {}

export const NodeSelection = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  action: Schema.Literals(["enroll", "check", "drain", "resume", "revoke"]),
});

function persist<A>(query: () => PromiseLike<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new NodeUnavailable(),
  });
}

function reserve(total: number, floor: number, percent: number) {
  return Math.max(floor, Math.ceil((total * percent) / 100));
}

export function capacity(
  evidence: NodeEvidence,
  platform = {
    cpuMillicores: 0,
    memoryBytes: 0,
    diskBytes: 0,
  },
) {
  const defaults = catalog.admissionDefaults;
  const { cpuMillicores, memoryBytes, diskBytes } = evidence;
  const cpu =
    cpuMillicores -
    reserve(
      cpuMillicores,
      Math.max(
        platform.cpuMillicores,
        defaults.nodePlatformCpuReserveMinimumMillicores,
      ),
      defaults.nodePlatformCpuReservePercent,
    );
  const memory = Math.min(
    evidence.memoryAvailableBytes,
    memoryBytes -
      reserve(
        memoryBytes,
        Math.max(
          platform.memoryBytes,
          defaults.nodePlatformMemoryReserveMinimumBytes,
        ),
        defaults.nodePlatformMemoryReservePercent,
      ),
  );
  const storage =
    evidence.diskAvailableBytes -
    reserve(
      diskBytes,
      Math.max(platform.diskBytes, defaults.nodeDiskReserveMinimumBytes),
      defaults.nodeDiskReservePercent,
    );
  if (
    cpu <= 0 ||
    memory <= 0 ||
    storage <= 0 ||
    evidence.diskAvailableBytes > diskBytes ||
    evidence.memoryAvailableBytes > memoryBytes
  )
    return null;
  return { cpuMillicores: cpu, memoryBytes: memory, storageBytes: storage };
}

const runtime = catalog.runtime;
const stack = [
  `containerd ${runtime.containerd}`,
  `Kata ${runtime.kataContainers} ${runtime.kataRuntime}`,
  `${runtime.vmm} ${runtime.bundledQemu}`,
  `BuildKit ${runtime.buildKit}`,
  // The v1 catalog field measures the host tools. Customer versions live in each image.
  `Node ${runtime.taskRunnerNode}`,
  `PostgreSQL ${runtime.postgresql}`,
].join(" / ");

export function preflightFailure(evidence: NodeEvidence, bundleDigest: string) {
  const baseline = catalog.runtime.hostBaseline;
  if (
    evidence.ubuntu !== baseline.osVersion ||
    evidence.kernel !== baseline.kernelRelease ||
    evidence.architecture !== baseline.architecture ||
    !evidence.cgroupV2
  )
    return "Unsupported host";
  if (!evidence.kvm) return "KVM unavailable";
  if (
    !evidence.runtime ||
    evidence.stack !== stack ||
    evidence.bundleDigest !== bundleDigest
  )
    return "Runtime verification failed";
  if (!evidence.storage) return "Storage check failed";
  if (!evidence.network) return "Network check failed";
  return null;
}

// Use database time, including across restarts. An interrupted exchange
// can be replaced after 20 seconds but can never publish a late response.
const pending = sql<boolean>`${nodes.finishedAt} is null and ${nodes.startedAt} between clock_timestamp() - interval '20 seconds' and clock_timestamp()`;
export const fresh = sql<boolean>`${nodes.startedAt} between clock_timestamp() - interval '2 minutes' and clock_timestamp()
 and ${nodes.finishedAt} between ${nodes.startedAt} and least(clock_timestamp(), ${nodes.startedAt} + interval '20 seconds')`;

export const inspectNode = Effect.fnUntraced(function* (
  node: typeof nodes.$inferSelect,
) {
  const { id, ownerId, hostId, challenge, action } = node;
  if (
    !node.enrolledAt ||
    node.revokedAt ||
    node.drainingAt ||
    !challenge ||
    !action
  ) {
    return { reason: "Preflight unconfirmed", evidence: null };
  }
  const verified = yield* verifyPreflight(
    { nodeId: id, ownerId, hostId, challenge, action },
    node.publicKey,
    node.receipt,
  );
  const reason = verified
    ? preflightFailure(verified.evidence, node.bundleDigest)
    : "Preflight unconfirmed";
  return { reason, evidence: verified && !reason ? verified.evidence : null };
});

// A mismatched assignment blocks both hosts, including a request to resume.
const reservations = sql<number>`(
    select count(*) from ${starts}
    where (${starts.nodeId} = ${nodes.id} or ${starts.execution}->>'issuedNodeId' = ${nodes.id}::text)
      and ${starts.state} in ('reserved', 'recovery')
  )`.mapWith(Number);

// Grants come from the inventory administrator, never from a request. Use
// the same predicate for each write, including completion after node I/O.
function managedBy(userId: string) {
  return or(
    eq(nodes.ownerId, userId),
    sql`exists (
      select 1 from "WorkloadNodeAdmins" a
      where a."nodeId" = ${nodes.id} and a."userId" = ${userId}
    )`,
  );
}

export const listNodes = Effect.fn("listNodes")(function* (userId: string) {
  const items = yield* persist(() =>
    database
      .select({
        node: nodes,
        quarantined: sql<boolean>`exists (select from "ControlNodeHolds" h where h."nodeId"=${nodes.id})`,
        checking: pending,
        current: fresh,
        reservations,
        retiring: sql<boolean>`${retirements.id} is not null`,
      })
      .from(nodes)
      .leftJoin(retirements, eq(retirements.nodeId, nodes.id))
      .where(managedBy(userId))
      .orderBy(nodes.name, nodes.id),
  );
  const result = [];
  for (const {
    node,
    checking,
    current,
    reservations,
    retiring,
    quarantined,
  } of items) {
    const { id, name, revision, challenge, action } = node;
    const item = {
      id,
      name,
      revision,
      canRevoke: node.ownerId === userId,
      enrolled: !!node.enrolledAt,
      revoked: !!node.revokedAt,
      draining: !!node.drainingAt,
      checking: !!checking,
      checkedAt: node.finishedAt,
      reservations,
      retiring,
      quarantined,
    };
    if (node.revokedAt) {
      result.push({ ...item, status: "Revoked", capacity: null });
      continue;
    }
    if (quarantined) {
      result.push({ ...item, status: "Quarantined", capacity: null });
      continue;
    }
    if (node.drainingAt) {
      result.push({
        ...item,
        status: reservations ? "Draining" : "Drained",
        capacity: null,
      });
      continue;
    }
    if (checking) {
      result.push({ ...item, status: "Checking…", capacity: null });
      continue;
    }
    if (!node.enrolledAt || !challenge || !action) {
      result.push({
        ...item,
        status: node.enrolledAt
          ? "Check required"
          : node.startedAt
            ? "Enrollment unconfirmed"
            : "Not enrolled",
        capacity: null,
      });
      continue;
    }
    if (!current || !node.finishedAt) {
      result.push({
        ...item,
        status: node.finishedAt ? "Preflight expired" : "Check interrupted",
        capacity: null,
      });
      continue;
    }
    const { reason, evidence } = yield* inspectNode(node);
    const available = evidence ? capacity(evidence) : null;
    result.push({
      ...item,
      status:
        reason ?? (available ? "Preflight passed" : "Insufficient capacity"),
      capacity: available,
    });
  }
  return result;
});

export const manageNode = Effect.fn("manageNode")(function* (
  userId: string,
  input: typeof NodeSelection.Type,
) {
  const { id, action, revision } = input;
  const owned = and(
    eq(nodes.id, id),
    action === "revoke" ? eq(nodes.ownerId, userId) : managedBy(userId),
    isNull(nodes.revokedAt),
    action === "revoke"
      ? undefined
      : sql`not exists (select from "ControlNodeHolds" h where h."nodeId"=${nodes.id})`,
    sql`not exists (select 1 from ${retirements} where ${retirements.nodeId} = ${nodes.id})`,
  );
  // The identity never changes. Revocation wins even when a new check
  // has started since the operator opened the confirmation.
  if (action === "revoke") {
    const [revoked] = yield* persist(() =>
      database
        .update(nodes)
        .set({
          revokedAt: sql`clock_timestamp()`,
          revision: sql`${nodes.revision}+1`,
        })
        .where(owned)
        .returning({ id: nodes.id }),
    );
    if (!revoked) return yield* new NodeUnavailable();
    return;
  }
  if (action === "drain" || action === "resume") {
    // Invalidate the challenge as well as the advertisement. A preflight
    // in flight before the drain must never reopen placement on resume.
    const [changed] = yield* persist(() =>
      database
        .update(nodes)
        .set({
          drainingAt: action === "drain" ? sql`clock_timestamp()` : null,
          revision: revision + 1,
          startedAt: null,
          finishedAt: null,
          challenge: null,
          receipt: null,
          action: null,
        })
        .where(
          and(
            owned,
            eq(nodes.revision, revision),
            isNotNull(nodes.enrolledAt),
            action === "drain"
              ? isNull(nodes.drainingAt)
              : and(isNotNull(nodes.drainingAt), sql`${reservations} = 0`),
          ),
        )
        .returning({ id: nodes.id }),
    );
    if (!changed) return yield* new NodeUnavailable();
    return;
  }
  const [claim] = yield* persist(() =>
    database
      .update(nodes)
      .set({
        action,
        revision: revision + 1,
        challenge: sql`gen_random_uuid()`,
        startedAt: sql`clock_timestamp()`,
        finishedAt: null,
        receipt: null,
      })
      .where(
        and(
          owned,
          isNull(nodes.drainingAt),
          eq(nodes.revision, revision),
          or(isNull(nodes.startedAt), sql`not (${pending})`),
          action === "enroll"
            ? isNull(nodes.enrolledAt)
            : isNotNull(nodes.enrolledAt),
        ),
      )
      .returning(),
  );
  if (!claim?.challenge) return yield* new NodeUnavailable();

  // Co-admins act on the registered operator's node. The guest must see
  // exactly the immutable owner ID installed on the host.
  const { challenge, hostId, ownerId, publicKey } = claim;
  const receipt = yield* requestPreflight(
    { nodeId: id, hostId, ownerId, challenge, action },
    publicKey,
  );
  const [completed] = yield* persist(() =>
    database
      .update(nodes)
      .set({
        receipt,
        finishedAt: sql`clock_timestamp()`,
        enrolledAt:
          action === "enroll" && receipt ? sql`clock_timestamp()` : undefined,
      })
      .where(and(owned, eq(nodes.challenge, challenge), pending))
      .returning({ id: nodes.id }),
  );
  if (!completed) return yield* new NodeUnavailable();
});
