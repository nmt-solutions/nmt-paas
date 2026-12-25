import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { PoolClient } from "pg";
import env from "../env/vars";
import { controlPool } from "./control-plane";

export class LifecycleUnavailable extends Data.TaggedError(
  "LifecycleUnavailable",
) {}

// Promise callers still distinguish their original transaction errors. Keep
// diagnostics out of the Effect error presented at the web boundary.
export class LifecycleWriteFailed extends Data.TaggedError(
  "LifecycleWriteFailed",
)<{
  failure: Redacted.Redacted<unknown>;
}> {}

export function legacyFailure(error: unknown) {
  return error instanceof LifecycleWriteFailed
    ? Redacted.value(error.failure)
    : error;
}

export function writeFailure(cause: unknown) {
  return new LifecycleWriteFailed({ failure: Redacted.make(cause) });
}

export function lifecycleQuery<A>(query: () => Promise<A>) {
  return Effect.tryPromise({
    try: query,
    catch: () => new LifecycleUnavailable(),
  });
}

// Dedicated checkouts use the same recovery fence without competing for the
// ordinary pool slots needed by a running operation or a visibility commit.
export const withLifecycleSession = Effect.fn("withLifecycleSession")(
  function* <A, E, R>(
    operation: (client: PoolClient) => Effect.Effect<A, E, R>,
  ) {
    const pool = yield* Effect.acquireRelease(
      Effect.sync(() =>
        controlPool({
          connectionString: env.databaseUrl,
          max: 1,
          connectionTimeoutMillis: 5000,
        }),
      ),
      (pool) => Effect.promise(() => pool.end()),
    );
    // Destroy the dedicated session even if interrupted in pg_advisory_lock.
    // Returning it for reuse could transfer the lock to another request.
    const client = yield* Effect.acquireRelease(
      lifecycleQuery(() => pool.connect()),
      (client) =>
        Effect.callback<void>((resume) => {
          // pg-pool removes the checkout from its list before its socket closes.
          // Wait for removal to finish even when cancelling a pending lock query.
          pool.once("remove", () => resume(Effect.void));
          client.release(true);
        }),
    );
    const lost = Effect.callback<never, LifecycleUnavailable>((resume) => {
      const fail = () => resume(Effect.fail(new LifecycleUnavailable()));
      client.once("error", fail);
      return Effect.sync(() => {
        client.off("error", fail);
      });
    });
    return yield* Effect.raceFirst(lost, operation(client));
  },
  Effect.scoped,
);

export function withAppLifecycle<A, E, R>(
  appId: number,
  operation: Effect.Effect<A, E, R>,
) {
  return withLifecycleSession((client) =>
    lifecycleQuery(() =>
      client.query("SELECT pg_advisory_lock(2121, $1)", [appId]),
    ).pipe(Effect.andThen(operation)),
  );
}
