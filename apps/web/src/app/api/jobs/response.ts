import { allowanceMessage } from "@nmt/jobs/contract";
import * as Effect from "effect/Effect";
import type { InvalidTaskKey } from "@/services/task-credentials";
import { catalog } from "@/services/platform-catalog";
import { SubmissionRejected } from "@/services/task-submission";
import type { PinUnavailable } from "@/services/task-release-pins";
import type { ScheduleRejected } from "@/services/task-schedules";

const failures = {
  scope: [404, "Task unavailable. Check your access."],
  task: [404, "Task unavailable. Check the current version."],
  conflict: [
    409,
    "This key was used for a different request. Choose a new key.",
  ],
  held: [409, "This version is on hold."],
  size: [409, "Check the task size and plan limits."],
  allowance: [
    429,
    "Usage quota exhausted. Wait for the monthly reset or upgrade your plan.",
  ],
  count: [429, "Your task queue is full. Try again later."],
  fanout: [429, "This run has reached its child task limit."],
  bytes: [429, "Your queue has no room for this input. Try again later."],
  objects: [429, "Storage limit reached. Free up space or upgrade your plan."],
  payload: [413, "Use JSON within the task’s input limit."],
  storage: [503, "Couldn’t confirm. Retry with the same key."],
  invalid: [400, "Check the task, JSON input and idempotency key."],
  session: [401, "Log in again."],
  runInput: [400, "Check the run ID."],
  key: [401, "Check your Jobs credential."],
  schedules: [
    429,
    "Your account has reached its schedule limit. Remove a schedule to add another.",
  ],
  removed: [
    409,
    "This schedule was removed. Start a new schedule to run it again.",
  ],
  scheduleConflict: [
    409,
    "A different schedule was already saved. Close this form and check your schedules.",
  ],
  scheduleInput: [
    400,
    "Check the task, JSON input and interval in whole minutes.",
  ],
} as const;

export function failure(reason: keyof typeof failures, resetsAt?: string) {
  const [status, message] = failures[reason];
  if (reason === "allowance" && resetsAt) {
    return Response.json(
      {
        message: allowanceMessage(resetsAt),
        resetsAt,
        account: "/account",
      },
      { status, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return Response.json({ message }, { status });
}

// Bound the transport separately from the compact, pinned payload. Leave
// room for the task, key and console target, including chunked requests.
export const readRequest = Effect.fnUntraced(function* (
  request: Request,
  limit = catalog.plans.pro.maxPayloadBytes + 1024,
) {
  const body = request.body;
  if (!body) return yield* new SubmissionRejected({ reason: "invalid" });
  return yield* Effect.tryPromise({
    try: async () => {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) throw new SubmissionRejected({ reason: "payload" });
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(chunks),
      );
      return JSON.parse(text) as unknown;
    },
    catch: (cause) =>
      cause instanceof SubmissionRejected
        ? cause
        : new SubmissionRejected({ reason: "invalid" }),
  });
});

export function respond<A>(
  program: Effect.Effect<
    A,
    | PinUnavailable
    | InvalidTaskKey
    | SubmissionRejected
    | ScheduleRejected
    | { _tag: "SchemaError" }
  >,
  status = 202,
  invalid: "invalid" | "scheduleInput" | "runInput" = "invalid",
) {
  return Effect.runPromise(
    program.pipe(
      Effect.match({
        onSuccess: (run) =>
          Response.json(run, {
            status,
            headers: { "Cache-Control": "private, no-store" },
          }),
        onFailure: (error) =>
          failure(
            error._tag === "InvalidTaskKey"
              ? "key"
              : "reason" in error
                ? error.reason
                : invalid,
            error._tag === "PinUnavailable" ? error.resetsAt : undefined,
          ),
      }),
    ),
  );
}
