import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { ResourceStarts } from "./resource-starts";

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
    state: text({ enum: ["pending", "uncertain"] })
      .notNull()
      .default("pending"),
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
    check("machine_state", sql`${operation.state} in ('pending','uncertain')`),
  ],
);
