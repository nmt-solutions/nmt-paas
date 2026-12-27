import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { ResourceStarts } from "./resource-starts";
import { WorkloadNodes } from "./workload-nodes";

// Inventory and price are registered out of band. The console can only
// change policy on a pool already assigned to its operator.
export const ProvisioningPools = pgTable(
  "ProvisioningPools",
  {
    id: uuid().primaryKey().defaultRandom(),
    operatorId: text().notNull(),
    name: text().notNull(),
    costPaise: integer().notNull(),
    revision: integer().notNull().default(0),
    enabled: boolean().notNull().default(false),
    maxNodes: integer().notNull().default(4),
    budgetPaise: integer().notNull().default(0),
    costApproved: boolean().notNull().default(false),
    updatedAt: timestamp({ withTimezone: true }),
  },
  (pool) => [
    unique().on(pool.operatorId, pool.name),
    check("pool_price", sql`${pool.costPaise} >= 0`),
    check("pool_budget", sql`${pool.budgetPaise} >= 0`),
    check("pool_limit", sql`${pool.maxNodes} between 1 and 4`),
    check("pool_revision", sql`${pool.revision} >= 0`),
  ],
);

export const PoolMachines = pgTable(
  "PoolMachines",
  {
    hostId: text().primaryKey(),
    poolId: uuid()
      .notNull()
      .references(() => ProvisioningPools.id),
    bundleDigest: text().notNull(),
    quarantined: boolean().notNull().default(true),
  },
  (machine) => [
    unique().on(machine.poolId, machine.hostId, machine.bundleDigest),
    check(
      "machine_pin",
      sql`${machine.hostId} ~ '^[0-9a-f]{64}$' and ${machine.bundleDigest} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

// Only inventory administrators can register a tunnel and receipt key.
// Approval is independent of both planning and the connection directory.
export const ExistingHosts = pgTable(
  "ExistingHosts",
  {
    hostId: text().primaryKey(),
    poolId: uuid().notNull(),
    bundleDigest: text().notNull(),
    nodeId: uuid().notNull().unique(),
    name: text().notNull(),
    publicKey: text().notNull().unique(),
    endpoint: text().notNull().unique(),
    template: text({ enum: ["existing-linux-v1"] }).notNull(),
    // The signed manager is shared by both adapters. MAAS identities are
    // registered atomically with it and covered by the same immutable row.
    maasControllerId: text(),
    maasSystemId: text(),
    maasHardwareUuid: uuid().unique(),
    maasDiskSerial: text().unique(),
  },
  (host) => [
    foreignKey({
      columns: [host.poolId, host.hostId, host.bundleDigest],
      foreignColumns: [
        PoolMachines.poolId,
        PoolMachines.hostId,
        PoolMachines.bundleDigest,
      ],
    }),
    check("host_key", sql`${host.publicKey} ~ '^[0-9a-f]{64}$'`),
    check(
      "host_endpoint",
      sql`${host.endpoint} ~ '^https?://(127[.]0[.]0[.]1|[[]::1[]]):[1-9][0-9]{0,4}/api/v1$' and substring(${host.endpoint} from ':([0-9]{1,5})/api/v1$')::integer <= 65535`,
    ),
    check("host_template", sql`${host.template} = 'existing-linux-v1'`),
    check("host_name", sql`length(trim(${host.name})) between 1 and 64`),
    unique().on(host.maasControllerId, host.maasSystemId),
    check(
      "maas_identity",
      sql`
      num_nonnulls(${host.maasControllerId}, ${host.maasSystemId}, ${host.maasHardwareUuid}, ${host.maasDiskSerial}) = 0
      or (
        num_nonnulls(${host.maasControllerId}, ${host.maasSystemId}, ${host.maasHardwareUuid}, ${host.maasDiskSerial}) = 4
        and ${host.maasControllerId} ~ '^[a-z0-9]{6}$'
        and ${host.maasSystemId} ~ '^[a-z0-9]{6}$'
        and ${host.maasSystemId} not in (${host.maasControllerId}, 'dxhy4x', 'rebrww')
        and ${host.maasDiskSerial} ~ '^[A-Za-z0-9._-]{1,128}$'
      )
    `,
    ),
  ],
);

export const ProvisioningOperations = pgTable(
  "ProvisioningOperations",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: text().notNull(),
    requestId: uuid().notNull(),
    poolId: uuid().notNull(),
    hostId: text().notNull().unique(),
    bundleDigest: text().notNull(),
    revision: integer().notNull(),
    costPaise: integer().notNull(),
    state: text({ enum: ["pending", "uncertain", "enrolled", "cleaned"] })
      .notNull()
      .default("pending"),
    attempt: integer().notNull().default(0),
    checkingAt: timestamp({ withTimezone: true }),
    cleanupRequested: boolean().notNull().default(false),
    preflightFailed: boolean().notNull().default(false),
    maasStage: text({
      enum: ["allocating", "deploying", "installing", "deployed"],
    }),
    maasBlocked: boolean().notNull().default(false),
    maasCommandId: uuid(),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (operation) => [
    unique().on(operation.ownerId, operation.requestId),
    foreignKey({
      columns: [operation.ownerId, operation.requestId],
      foreignColumns: [ResourceStarts.ownerId, ResourceStarts.requestId],
    }),
    foreignKey({
      columns: [operation.poolId, operation.hostId, operation.bundleDigest],
      foreignColumns: [
        PoolMachines.poolId,
        PoolMachines.hostId,
        PoolMachines.bundleDigest,
      ],
    }),
    check("machine_cost", sql`${operation.costPaise} >= 0`),
    check(
      "maas_stage",
      sql`
      (${operation.maasStage} is null and ${operation.maasCommandId} is null)
      or (${operation.maasStage} is not null and ${operation.maasCommandId} is not null
        and ${operation.maasStage} in ('allocating','deploying','installing','deployed')
        and ${operation.state} in ('uncertain','enrolled')
        and not ${operation.cleanupRequested}
        and (${operation.state} <> 'enrolled' or ${operation.maasStage} = 'deployed'))
    `,
    ),
    check(
      "machine_state",
      sql`${operation.state} in ('pending','uncertain','enrolled','cleaned')`,
    ),
  ],
);

// Retirement is separate from the immutable, paid enrollment. Neither the
// host identity nor its original price becomes available for reuse.
export const WorkerRetirements = pgTable(
  "WorkerRetirements",
  {
    id: uuid().primaryKey().defaultRandom(),
    operationId: uuid()
      .notNull()
      .unique()
      .references(() => ProvisioningOperations.id),
    nodeId: uuid()
      .notNull()
      .unique()
      .references(() => WorkloadNodes.id),
    approval: text().notNull(),
    startedAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    attempt: integer().notNull().default(0),
    checkingAt: timestamp({ withTimezone: true }),
    stage: text({
      enum: ["draining", "fenced", "revoked", "releasing", "released"],
    })
      .notNull()
      .default("draining"),
    problem: text({
      enum: ["reservations", "data", "evidence", "identity", "disk", "outcome"],
    }),
    fence: jsonb(),
    sanitization: jsonb(),
    commandId: uuid().unique(),
    release: jsonb(),
    releasedAt: timestamp({ withTimezone: true }),
  },
  (item) => [
    check(
      "retirement_progress",
      sql`
      ${item.attempt} >= 0 and ${item.stage} in ('draining','fenced','revoked','releasing','released')
      and (${item.fence} is not null) = (${item.stage} <> 'draining')
      and (${item.sanitization} is not null) = (${item.stage} in ('releasing','released'))
      and (${item.commandId} is not null) = (${item.sanitization} is not null)
      and (${item.release} is not null) = (${item.stage} = 'released')
      and (${item.releasedAt} is not null) = (${item.release} is not null)`,
    ),
  ],
);
