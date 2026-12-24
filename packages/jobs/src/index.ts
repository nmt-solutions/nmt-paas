import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export { task } from "./task.js";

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
