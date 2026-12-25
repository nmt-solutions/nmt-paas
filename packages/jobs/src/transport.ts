import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

class NoReceipt extends Data.TaggedError("NoReceipt") {}

type Reply = { status: number; body: unknown };

// Own the response through the last byte. Aborting a fetch only while
// waiting for headers leaves a partially delivered receipt outstanding.
function exchange(url: URL | string, init: RequestInit) {
  return Effect.callback<Reply, NoReceipt>((resume, signal) => {
    async function read() {
      try {
        const response = await fetch(url, {
          ...init,
          signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
          redirect: "error",
        });
        const body: unknown = await response.json().catch(() => null);
        init.signal?.throwIfAborted();
        resume(Effect.succeed({ status: response.status, body }));
      } catch {
        resume(Effect.fail(new NoReceipt()));
      }
    }
    const pending = read();
    return Effect.promise(() => pending);
  }).pipe(Effect.timeout("15 seconds"));
}

export class JobsTransport extends Context.Service<
  JobsTransport,
  { exchange: typeof exchange }
>()("@nmt/jobs/JobsTransport") {
  static readonly layer = Layer.succeed(JobsTransport, { exchange });
}
