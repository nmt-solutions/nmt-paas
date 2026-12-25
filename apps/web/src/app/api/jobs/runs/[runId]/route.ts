import { managementLimit } from "@/services/management-limit";
import { runStatus } from "@nmt/jobs/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import superjson from "superjson";
import { checkSession, consoleSession } from "@/services/console-session";
import { inspectTaskRun } from "@/services/task-result";
import { failure } from "../../response";

const uuid = Schema.String.check(Schema.isUUID());
const encoder = new TextEncoder();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization"))
    return failure("session");
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  const { runId } = await params;
  if (!Schema.is(uuid)(runId)) return failure("runInput");

  const read = inspectTaskRun(session.user.id, runId).pipe(
    Effect.timeout("10 seconds"),
  );
  const initial = await Effect.runPromise(read.pipe(Effect.result), {
    signal: request.signal,
  });
  if (initial._tag === "Failure") return failure("scope");

  // Owner tools need one snapshot, without the EventSource subscription,
  // log, review target or task data. Both views use the same locked read.
  if (request.headers.get("accept") === "application/json") {
    const run = initial.success;
    return Effect.runPromise(
      Schema.decodeEffect(runStatus)({
        ...run,
        deadline: run.deadline.toISOString(),
      }).pipe(
        Effect.match({
          onSuccess: (status) =>
            Response.json(status, {
              headers: { "Cache-Control": "private, no-store", Vary: "Accept" },
            }),
          onFailure: () => failure("storage"),
        }),
      ),
    );
  }

  // Re-read the same run under current ownership, even after it finishes.
  // A terminal result can expire or a hook can still be waiting for review.
  const next = Effect.gen(function* () {
    yield* Effect.sleep("2500 millis");
    yield* checkSession(session);
    return yield* read;
  });
  const stream = Stream.make(initial.success).pipe(
    Stream.concat(Stream.fromEffectRepeat(next)),
    Stream.map((snapshot) => `data: ${superjson.stringify(snapshot)}\n\n`),
    Stream.catch(() => Stream.make("event: unavailable\ndata: {}\n\n")),
    Stream.map((frame) => encoder.encode(frame)),
    Stream.toReadableStreamWith(Context.empty(), { signal: request.signal }),
  );
  return new Response(stream, {
    headers: {
      "Cache-Control": "private, no-store, no-transform",
      "Content-Type": "text/event-stream",
      "X-Accel-Buffering": "no",
    },
  });
}
