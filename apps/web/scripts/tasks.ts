import { ownerConnection, ownerSubmission } from "@nmt/jobs/contract";
import { ownerTaskPrograms, OwnerTaskError } from "@nmt/jobs/owner";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { interrupted, readConsoleInput } from "./console-input.mjs";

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
  const input = yield* readConsoleInput(
    action === "submit" ? 25_000_000 : undefined,
  ).pipe(Effect.mapError(invalid));
  const { origin, session, submission } = yield* Schema.decodeUnknownEffect(
    envelope,
    {
      onExcessProperty: "error",
    },
  )(input).pipe(Effect.mapError(invalid));
  const client = ownerTaskPrograms({ origin, session });
  if ((action === "submit") !== Boolean(submission)) return yield* invalid();
  const result = yield* action === "submit"
    ? client.submit(submission!)
    : client[action](runId);
  yield* Console.log(JSON.stringify(result));
  return 0;
});

process.exitCode = await Effect.runPromise(
  Effect.raceFirst(interrupted, tasks(process.argv.slice(2))).pipe(
    Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
  ),
);
