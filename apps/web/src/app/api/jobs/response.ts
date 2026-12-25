import { requestBytes } from "@/services/request-body";
import {
  type ManagementLimited,
  rateResponse,
} from "@/services/management-limit";
import { allowanceMessage, taskFailures } from "@nmt/jobs/contract";
import * as Effect from "effect/Effect";
import type { InvalidTaskKey } from "@/services/task-credentials";
import { catalog } from "@/services/platform-catalog";
import { SubmissionRejected } from "@/services/task-submission";
import type { PinUnavailable } from "@/services/task-release-pins";
import type { ScheduleRejected } from "@/services/task-schedules";

const failures = {
  ...taskFailures,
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
  const bytes = yield* requestBytes(request, limit).pipe(
    Effect.mapError(
      ({ status }) =>
        new SubmissionRejected({
          reason: status === 413 ? "payload" : "invalid",
        }),
    ),
  );
  return yield* Effect.try({
    try: () =>
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      ) as unknown,
    catch: () => new SubmissionRejected({ reason: "invalid" }),
  });
});

export function respond<A>(
  program: Effect.Effect<
    A,
    | PinUnavailable
    | ManagementLimited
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
          error._tag === "ManagementLimited"
            ? rateResponse(error.seconds)
            : failure(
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
