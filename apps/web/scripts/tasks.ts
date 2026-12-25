import { ownerConnection, ownerSubmission } from "@nmt/jobs/contract";
import { ownerTasks, OwnerTaskError } from "@nmt/jobs/owner";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readConsoleInput } from "./console-input.mjs";

const command = Schema.Union([
  Schema.Tuple([Schema.Literal("submit")]),
  Schema.Tuple([
    Schema.Literals(["status", "cancel"]),
    Schema.String.check(Schema.isUUID()),
  ]),
]);
const envelope = Schema.fromJsonString(
  Schema.Struct({
    ...ownerConnection.fields,
    submission: Schema.optionalKey(ownerSubmission),
  }),
);

const invalid = () =>
  new OwnerTaskError({
    message:
      "Supply your console session and task request as JSON on standard input.",
  });

const tasks = Effect.fn("tasks")(function* (args: string[]) {
  const [action, runId] = yield* Schema.decodeUnknownEffect(command)(args).pipe(
    Effect.mapError(
      () =>
        new OwnerTaskError({
          message:
            "Usage: tasks submit | tasks status <run-id> | tasks cancel <run-id>",
        }),
    ),
  );
  // Allow escaped JSON for the largest payload plus the launcher envelope.
  const input = yield* Effect.tryPromise({
    try: () => readConsoleInput(action === "submit" ? 25_000_000 : undefined),
    catch: invalid,
  });
  const { origin, session, submission } = yield* Schema.decodeUnknownEffect(
    envelope,
    {
      onExcessProperty: "error",
    },
  )(input).pipe(Effect.mapError(invalid));
  const client = ownerTasks({ origin, session });
  const result = yield* Effect.tryPromise({
    try: async () => {
      if (action === "submit" && submission) return client.submit(submission);
      if (action !== "submit" && !submission) return client[action](runId);
      throw invalid();
    },
    catch: (error) => (error instanceof OwnerTaskError ? error : invalid()),
  });
  yield* Console.log(JSON.stringify(result));
  return 0;
});

process.exitCode = await Effect.runPromise(
  tasks(process.argv.slice(2)).pipe(
    Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
  ),
);
