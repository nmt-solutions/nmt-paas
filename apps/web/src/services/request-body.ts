import "server-only";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

class InvalidBody extends Data.TaggedError("InvalidBody")<{
  status: 400 | 413;
}> {}

const invalid = () => new InvalidBody({ status: 400 });

// The signature covers the original bytes. Stop before decoding on disconnect,
// deadline or overflow, even if a peer never finishes its last chunk.
export const requestBytes = Effect.fn("requestBytes")(function* (
  request: Request,
  limit: number,
) {
  const body = request.body;
  if (!body) return yield* invalid();
  const reader = yield* Effect.acquireRelease(
    Effect.try({ try: () => body.getReader(), catch: invalid }),
    (reader) =>
      Effect.promise(async () => {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }),
  );
  const disconnected = Effect.callback<never, InvalidBody>((resume) => {
    const abort = () => resume(Effect.fail(invalid()));
    if (request.signal.aborted) return abort();
    request.signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() =>
      request.signal.removeEventListener("abort", abort),
    );
  });
  const read = Effect.gen(function* () {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = yield* Effect.tryPromise({
        try: () => reader.read(),
        catch: invalid,
      });
      if (request.signal.aborted) return yield* invalid();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > limit) return yield* new InvalidBody({ status: 413 });
      chunks.push(value);
    }
  });
  return yield* Effect.raceFirst(disconnected, read).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(invalid()),
    }),
  );
}, Effect.scoped);
