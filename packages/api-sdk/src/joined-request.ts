import * as Effect from "effect/Effect";

// An interrupt should signal the adapter immediately, but cannot release a
// lifecycle lock, buffer or staging directory until the adapter has finished.
export function joinedRequest<A, E>(options: {
  try: (signal: AbortSignal) => Promise<A>;
  catch: (cause: unknown) => E;
}) {
  return Effect.callback<A, E>((resume, signal) => {
    async function run() {
      try {
        const value = await options.try(signal);
        resume(Effect.succeed(value));
      } catch (cause) {
        resume(Effect.fail(options.catch(cause)));
      }
    }
    const pending = run();
    return Effect.promise(() => pending);
  });
}
