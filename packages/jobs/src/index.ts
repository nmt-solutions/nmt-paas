import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import {
  allowanceMessage,
  allowanceReset,
  receipt,
  trigger,
} from "./contract.js";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export { task, type TaskContext } from "./task.js";

class SerializationError extends Schema.TaggedError<SerializationError>()(
  "SerializationError",
  { message: Schema.String },
) {}

// JSON.stringify alone drops undefined fields and turns non-finite numbers
// into null. Reject values that would change across a durable JSON boundary.
const encode = Effect.fnUntraced(function* (value: unknown, maxBytes: number) {
  const invalid = new SerializationError({ message: "Use a JSON value." });
  const json = yield* Effect.try({
    try: () => JSON.stringify(value),
    catch: () => invalid,
  });
  if (json === undefined) return yield* invalid;
  if (!Number.isSafeInteger(maxBytes) || Buffer.byteLength(json) > maxBytes) {
    return yield* new SerializationError({
      message: "JSON byte limit exceeded.",
    });
  }
  if (!isDeepStrictEqual(JSON.parse(json), value)) return yield* invalid;
  return json;
});

export function serialize(value: unknown, maxBytes: number): string {
  return Effect.runSync(encode(value, maxBytes));
}

export class TriggerError extends Schema.TaggedError<TriggerError>()(
  "TriggerError",
  {
    message: Schema.String,
    idempotencyKey: Schema.String,
    status: Schema.optionalKey(Schema.Int),
    resetsAt: Schema.optionalKey(allowanceReset.fields.resetsAt),
    account: Schema.optionalKey(allowanceReset.fields.account),
  },
) {}

// This configuration belongs to the calling backend's runtime. It is never
// required to import a task definition or discover a module during a build.
const connection = Schema.Struct({
  NMT_JOBS_URL: Schema.NonEmptyString,
  NMT_JOBS_TOKEN: Schema.String.check(
    Schema.isPattern(/^nmt_jobs_[A-Za-z0-9_-]{43}$/),
  ),
});

const submit = Effect.fnUntraced(function* (
  taskId: string,
  payload: unknown,
  idempotencyKey: string,
) {
  const invalid = new TriggerError({
    message: "Check the task ID, JSON input and idempotency key.",
    idempotencyKey,
  });
  const input = yield* Schema.decodeUnknownEffect(trigger)({
    taskId,
    payload,
    idempotencyKey,
  }).pipe(Effect.mapError(() => invalid));
  // Only the server knows the pinned release and current plan limit.
  const body = yield* encode(input, Number.MAX_SAFE_INTEGER).pipe(
    Effect.mapError(() => invalid),
  );
  const configError = new TriggerError({
    message: "Configure the Jobs URL and server credential.",
    idempotencyKey,
  });
  const { NMT_JOBS_URL: origin, NMT_JOBS_TOKEN: token } =
    yield* Schema.decodeUnknownEffect(connection)(process.env).pipe(
      Effect.mapError(() => configError),
    );
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  ) {
    return yield* configError;
  }

  const uncertain = new TriggerError({
    message: "Could not confirm the run. Retry with the same idempotency key.",
    idempotencyKey,
  });
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(new URL("/api/jobs/trigger", url), {
        method: "POST",
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
      }),
    catch: () => uncertain,
  });
  if (response.status === 429) {
    // Queue and storage limits also return 429. Only a verified reset
    // should change the error or expose an account link to callers.
    const reset = yield* Effect.tryPromise(() => response.json()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(allowanceReset)),
      Effect.option,
    );
    if (Option.isSome(reset)) {
      return yield* new TriggerError({
        ...reset.value,
        message: allowanceMessage(reset.value.resetsAt),
        idempotencyKey,
        status: response.status,
      });
    }
  }
  if (response.status !== 202) {
    return yield* new TriggerError({
      message:
        response.status >= 500
          ? uncertain.message
          : "Task submission rejected.",
      idempotencyKey,
      status: response.status,
    });
  }
  const result = yield* Effect.tryPromise({
    try: () => response.json(),
    catch: () => uncertain,
  });
  return yield* Schema.decodeUnknownEffect(receipt)(result).pipe(
    Effect.mapError(() => uncertain),
  );
});

export const tasks = {
  trigger(
    taskId: string,
    payload: unknown,
    options?: { idempotencyKey?: string },
  ) {
    const key = options?.idempotencyKey ?? randomUUID();
    return Effect.runPromise(submit(taskId, payload, key));
  },
};
