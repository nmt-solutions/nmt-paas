import * as Effect from "effect/Effect";

type OwnedQueue = {
  close(): Promise<void>;
  disconnect(): Promise<void>;
};

// BullMQ drains processors before closing its Redis connection. A stalled
// Redis can also block the final acknowledgement or QUIT indefinitely.
// Disconnect only the transport after the grace period. Always join close()
// so processors finish their cleanup before the database pool is released.
export function closeQueue(queue: OwnedQueue) {
  const drain = Effect.promise(() => queue.close()).pipe(
    Effect.uninterruptible,
  );
  const disconnect = Effect.sleep("1 second").pipe(
    Effect.andThen(
      Effect.promise(() => queue.disconnect()).pipe(Effect.uninterruptible),
    ),
    Effect.andThen(Effect.never),
  );
  return Effect.raceFirst(drain, disconnect);
}
