import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { database } from "@repo/database";
import { effectivePlan } from "@repo/database/access-layer/effective-plan";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  ArtifactTransfers as legacy,
  PublicTransfers as transfers,
  UserAccounts as accounts,
} from "@repo/database/schema";
import { planTerms } from "./plan-terms";

type Tx = Parameters<Parameters<typeof database.transaction>[0]>[0];
type Instance = Pick<
  typeof transfers.$inferSelect,
  "ownerId" | "serviceId" | "environmentId"
>;

export class TransferLimit extends Schema.TaggedError<TransferLimit>()(
  "TransferLimit",
  {},
) {}

export class TransferRevoked extends Schema.TaggedError<TransferRevoked>()(
  "TransferRevoked",
  {},
) {}

export class TransferUnavailable extends Schema.TaggedError<TransferUnavailable>()(
  "TransferUnavailable",
  {},
) {}

// Prior download receipts remain authoritative. New responses use one
// counter per instance and month so streams don't create a row per chunk.
export async function outboundBytes(tx: Tx, ownerId: string, month: string) {
  const [usage] = await tx
    .select({
      bytes: sql<number>`coalesce(sum(${transfers.bytes}),0) + (
        select coalesce(sum(${legacy.bytes}),0) from ${legacy}
        where ${legacy.ownerId}=${ownerId} and ${legacy.monthStart}=${month}
      )`.mapWith(Number),
    })
    .from(transfers)
    .where(
      and(eq(transfers.ownerId, ownerId), eq(transfers.monthStart, month)),
    );
  if (!usage) throw new TransferUnavailable();
  return usage.bytes;
}

export const chunkBytes = 64 * 1024;

// Check the live entitlement after acquiring the same owner lock as storage,
// renewal and purchase. Pace by actual release time across connections and
// replicas. Idle time cannot be banked for an initial or reconnect burst.
export const releaseBytes = Effect.fn("releasePublicBytes")(function* (
  db: typeof database,
  instance: Instance,
  authorize: (tx: Tx) => Promise<void>,
  bytes: number,
  remaining = bytes,
) {
  const { ownerId, serviceId, environmentId } = instance;
  const started = performance.now();
  while (true) {
    const delay = yield* Effect.tryPromise({
      try: (signal) =>
        db.transaction(async (tx) => {
          await authorize(tx);
          const key = eq(accounts.ownerId, ownerId);
          const [owner] = await tx
            .select({ id: accounts.ownerId })
            .from(accounts)
            .where(key)
            .for("update");
          if (!owner) throw new TransferUnavailable();

          const [clock] = await tx
            .select({
              plan: effectivePlan,
              month: sql<string>`date_trunc('month',clock_timestamp() at time zone 'UTC')::date::text`,
              idle: sql<
                number | null
              >`(select extract(epoch from clock_timestamp() - max(${transfers.releasedAt})) * 1000
            from ${transfers} where ${transfers.ownerId}=${ownerId}
              and ${transfers.serviceId}=${serviceId} and ${transfers.environmentId}=${environmentId})`.mapWith(
                Number,
              ),
            })
            .from(accounts)
            .where(key);
          if (!clock) throw new TransferUnavailable();
          const terms = planTerms(clock.plan);
          const used = await outboundBytes(tx, ownerId, clock.month);
          if (remaining > terms.monthlyPublicEgressBytes - used)
            throw new TransferLimit();
          if (!bytes) return 0;

          const elapsed = performance.now() - started;
          const costMs =
            (bytes * 8) / (terms.maxPublicEgressMbpsPerInstance * 1000);
          const wait = costMs - Math.min(elapsed, clock.idle ?? elapsed);
          if (wait > 0) return Math.ceil(wait);

          signal.throwIfAborted();
          const releasedAt = sql`clock_timestamp()`;
          await tx
            .insert(transfers)
            .values({
              ownerId,
              serviceId,
              environmentId,
              monthStart: clock.month,
              bytes,
              releasedAt,
            })
            .onConflictDoUpdate({
              target: [
                transfers.ownerId,
                transfers.monthStart,
                transfers.serviceId,
                transfers.environmentId,
              ],
              set: { bytes: sql`${transfers.bytes} + ${bytes}`, releasedAt },
            });
          return 0;
        }),
      catch: (cause) =>
        cause instanceof TransferLimit || cause instanceof TransferRevoked
          ? cause
          : new TransferUnavailable(),
    });
    if (!delay) return;
    // Do not hold a connection, lifecycle lock or the owner row while waiting.
    yield* Effect.sleep(delay);
  }
});
