// Guest entry point. This file is never imported by management.
import { readFile, rename, writeFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { definition, waitSeconds } from "./contract.js";
import { serialize } from "./index.js";
import { loadTaskModule } from "./modules.js";
import { definitions, TaskWait } from "./task.js";

const assignment = Schema.fromJsonString(
  Schema.Struct({
    token: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    module: definition.fields.module,
    exportName: definition.fields.exportName,
    id: definition.fields.id,
    hook: Schema.optionalKey(Schema.Literals(["onFailure", "onCancel"])),
    runId: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
    payload: Schema.Json,
    checkpoint: Schema.optionalKey(Schema.Json),
    maxCheckpointBytes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000000 })),
    ),
    maxResultBytes: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 16000000 }),
    ),
  }),
);

const execute = Effect.fnUntraced(function* (input: string, output: string) {
  // The broker supplies the assignment only after observing this boot.
  const raw = yield* Effect.tryPromise(() => readFile(input, "utf8")).pipe(
    Effect.retry({ times: 300, schedule: Schedule.spaced("100 millis") }),
  );
  const job = yield* Schema.decodeUnknownEffect(assignment)(raw);
  const result = yield* Effect.tryPromise(async () => {
    const entries = await loadTaskModule(job.module);
    const value = entries.find(([name]) => name === job.exportName)?.[1];
    if (
      !Predicate.isObject(value) ||
      !definitions.has(value) ||
      value.id !== job.id ||
      !Predicate.isFunction(value.run)
    ) {
      throw new Error("Task unavailable");
    }
    if (job.hook) {
      const handler = value[job.hook];
      if (
        !job.runId ||
        !Predicate.isObject(handler) ||
        !Predicate.isFunction(handler.run)
      )
        throw new Error("Hook unavailable");
      await handler.run(job.payload, { runId: job.runId });
      return "null";
    }
    const outcome = await value.run(job.payload, {
      checkpoint: job.checkpoint,
      waitFor: (seconds: number, progress: unknown) =>
        new TaskWait(seconds, progress),
    });
    if (outcome instanceof TaskWait) {
      if (!job.maxCheckpointBytes || !Schema.is(waitSeconds)(outcome.seconds))
        return "";
      const progress = serialize(outcome.checkpoint, job.maxCheckpointBytes);
      return `wait:${outcome.seconds}:${progress}`;
    }
    return serialize(outcome, job.maxResultBytes);
  }).pipe(Effect.catch(() => Effect.succeed("")));
  yield* Effect.tryPromise(() =>
    writeFile(output, job.token + "\n" + result, { flag: "wx" }),
  );
});

const [input, output] = process.argv.slice(2);
if (input && output) {
  await Effect.runPromise(execute(input, output));
} else {
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* execute("/run/nmt-task/assignment", "/scratch/pending");
      yield* Effect.tryPromise(() =>
        rename("/scratch/pending", "/scratch/result"),
      );
      // Keep this sandbox observable until the node confirms collection and
      // requests shutdown. Its independent lease bounds this wait.
      while (true) yield* Effect.sleep("1 second");
    }),
  );
}
