import { JobsTransport } from "./transport.js";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  allowanceReset,
  ownerConnection,
  ownerSubmission,
  receipt,
  runStatus,
  taskRefusal,
} from "./contract.js";
import { serialize } from "./index.js";

export class OwnerTaskError extends Schema.TaggedError<OwnerTaskError>()(
  "OwnerTaskError",
  {
    message: Schema.String,
    status: Schema.optionalKey(Schema.Int),
    resetsAt: Schema.optionalKey(allowanceReset.fields.resetsAt),
    account: Schema.optionalKey(allowanceReset.fields.account),
  },
) {}

type Connection = typeof ownerConnection.Type;

const uncertain = () =>
  new OwnerTaskError({
    message: "Could not confirm the run. Check its status again.",
  });

const retrySubmission = () =>
  new OwnerTaskError({
    message: "Could not confirm the run. Retry with the same key.",
  });

const request = Effect.fnUntraced(function* (
  connection: Connection,
  action:
    | { method: "GET"; runId: string }
    | { method: "DELETE" | "POST"; body: string },
  signal?: AbortSignal,
) {
  const { origin, session } = yield* Schema.decodeUnknownEffect(
    ownerConnection,
    {
      onExcessProperty: "error",
    },
  )(connection).pipe(
    Effect.mapError(
      () =>
        new OwnerTaskError({
          message: "Check the console origin and session.",
        }),
    ),
  );
  const url = origin + "/api/jobs/runs";
  const reading = action.method === "GET";
  const submitting = action.method === "POST";
  const unconfirmed = submitting ? retrySubmission : uncertain;
  const transport = yield* JobsTransport;
  const response = yield* transport
    .exchange(reading ? url + "/" + action.runId : url, {
      method: action.method,
      body: reading ? undefined : action.body,
      headers: {
        Accept: "application/json",
        ...(!reading && { "Content-Type": "application/json" }),
        Origin: origin,
        Cookie: "__Host-nmt-session=" + session,
      },
      signal,
    })
    .pipe(Effect.mapError(unconfirmed));
  if (response.status !== (submitting ? 202 : 200)) {
    const refusal = taskRefusal(response.status, response.body);
    return yield* new OwnerTaskError({
      ...(refusal ?? { message: unconfirmed().message }),
      status: response.status,
    });
  }
  return response.body;
});

type Submission = Omit<typeof ownerSubmission.Type, "payload"> & {
  payload: unknown;
};

const submit = Effect.fnUntraced(function* (
  connection: Connection,
  input: Submission,
  signal?: AbortSignal,
) {
  const invalid = () =>
    new OwnerTaskError({
      message: "Check the service, task, JSON input and idempotency key.",
    });
  const submission = yield* Schema.decodeUnknownEffect(ownerSubmission, {
    onExcessProperty: "error",
  })(input).pipe(Effect.mapError(invalid));
  const body = yield* Effect.try({
    try: () => serialize(submission, Number.MAX_SAFE_INTEGER),
    catch: invalid,
  });
  const result = yield* request(connection, { method: "POST", body }, signal);
  return yield* Schema.decodeUnknownEffect(receipt)(result).pipe(
    Effect.mapError(retrySubmission),
  );
});

const cancellation = Schema.Struct({ id: runStatus.fields.id });

const inspect = Effect.fnUntraced(function* (
  connection: Connection,
  runId: string,
  cancel: boolean,
  signal?: AbortSignal,
) {
  if (!Schema.is(runStatus.fields.id)(runId)) {
    return yield* new OwnerTaskError({ message: "Check the run ID." });
  }
  if (cancel) {
    const result = yield* request(
      connection,
      {
        method: "DELETE",
        body: JSON.stringify({ runId }),
      },
      signal,
    );
    if (!Schema.is(cancellation)(result) || result.id !== runId)
      return yield* uncertain();
  }
  // A cancellation receipt confirms the request, not the outcome. A result
  // can win the race or the guest might still be stopping.
  const body = yield* request(connection, { method: "GET", runId }, signal);
  const run = yield* Schema.decodeUnknownEffect(runStatus)(body).pipe(
    Effect.mapError(uncertain),
  );
  if (run.id !== runId) return yield* uncertain();
  return run;
});

type Options = { signal?: AbortSignal };

export function ownerTaskPrograms(input: Connection) {
  const connection = { ...input };
  return {
    submit(submission: Submission, options?: Options) {
      return submit(connection, submission, options?.signal).pipe(
        Effect.provide(JobsTransport.layer),
      );
    },
    status(runId: string, options?: Options) {
      return inspect(connection, runId, false, options?.signal).pipe(
        Effect.provide(JobsTransport.layer),
      );
    },
    cancel(runId: string, options?: Options) {
      return inspect(connection, runId, true, options?.signal).pipe(
        Effect.provide(JobsTransport.layer),
      );
    },
  };
}

export function ownerTasks(input: Connection) {
  const client = ownerTaskPrograms(input);
  return {
    submit: (submission: Submission, options?: Options) =>
      Effect.runPromise(client.submit(submission, options)),
    status: (runId: string, options?: Options) =>
      Effect.runPromise(client.status(runId, options)),
    cancel: (runId: string, options?: Options) =>
      Effect.runPromise(client.cancel(runId, options)),
  };
}
