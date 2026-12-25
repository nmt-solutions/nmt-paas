import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { Pool, PoolClient } from "pg";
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

type Lock = (
  resource: "app" | "project",
  id: number,
) => Effect.Effect<void, LifecycleUnavailable>;

const sessionLocks = Effect.fnUntraced(function* (
  client: PoolClient,
  pool: Pool,
) {
  // Keep PostgreSQL's full timestamp precision so a reused PID cannot match.
  const { rows } = yield* lifecycleQuery(() =>
    client.query<{ pid: number; started: string }>(
      `SELECT pid, backend_start::text AS started FROM pg_stat_activity
       WHERE pid = pg_backend_pid()`,
    ),
  );
  const session = rows[0];
  if (!session) return yield* new LifecycleUnavailable();

  // Closing the socket alone can leave PostgreSQL waiting for a lock while
  // retaining earlier child locks. Cancel only this session's advisory wait.
  const cancelWait = lifecycleQuery(() =>
    pool.query(
      `SELECT pg_cancel_backend(pid) FROM pg_stat_activity
       WHERE pid = $1 AND backend_start = $2::timestamptz
         AND datname = current_database() AND usename = current_user
         AND wait_event = 'advisory'`,
      [session.pid, session.started],
    ),
  ).pipe(Effect.asVoid);

  const lock: Lock = (resource, id) => {
    const namespace = resource === "app" ? 2121 : 2222;
    return lifecycleQuery(() =>
      client.query("SELECT pg_advisory_lock($1, $2)", [namespace, id]),
    ).pipe(
      Effect.onInterrupt(() => cancelWait),
      Effect.asVoid,
    );
  };
  return lock;
});

// Dedicated checkouts use the same recovery fence without competing for the
// ordinary pool slots needed by a running operation or a visibility commit.
export const withLifecycleSession = Effect.fn("withLifecycleSession")(
  function* <A, E, R>(
    operation: (client: PoolClient, lock: Lock) => Effect.Effect<A, E, R>,
  ) {
    const pool = yield* Effect.acquireRelease(
      Effect.sync(() =>
        controlPool({
          connectionString: env.databaseUrl,
          // Open a second fenced connection only to cancel a blocked wait.
          max: 2,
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
    const run = sessionLocks(client, pool).pipe(
      Effect.flatMap((lock) => operation(client, lock)),
    );
    return yield* Effect.raceFirst(lost, run);
  },
  Effect.scoped,
);

export function withAppLifecycle<A, E, R>(
  appId: number,
  operation: Effect.Effect<A, E, R>,
) {
  return withLifecycleSession((_, lock) =>
    lock("app", appId).pipe(Effect.andThen(operation)),
  );
}
