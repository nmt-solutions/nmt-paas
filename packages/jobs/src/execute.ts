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
    logRate: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000000 })),
    ),
    logBytes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 250000000 })),
    ),
    checkpoint: Schema.optionalKey(Schema.Json),
    maxCheckpointBytes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000000 })),
    ),
    maxResultBytes: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 16000000 }),
    ),
  }),
);

// One guest serves one assignment. Count writes without retaining their
// contents, even during module loading. Direct file descriptor writes still
// go to the VM's null device. The broker never accepts guest log text.
function measureOutput(rate: number, limit: number) {
  let total = 0;
  let truncated = false;
  let recent = 0;
  const window = new Map<number, number>();

  function write(
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void,
  ) {
    const now = Math.floor(performance.now());
    // At most one bucket per millisecond across stdout and stderr.
    for (const [time, bytes] of window) {
      if (now - time < 1000) break;
      window.delete(time);
      recent -= bytes;
    }
    const bytes =
      typeof chunk === "string"
        ? Buffer.byteLength(
            chunk,
            typeof encoding === "string" ? encoding : "utf8",
          )
        : chunk.byteLength;
    const accepted = Math.min(bytes, rate - recent, limit - total);
    if (accepted < bytes) truncated = true;
    if (accepted > 0) {
      window.set(now, (window.get(now) ?? 0) + accepted);
      recent += accepted;
      total += accepted;
    }
    const done = typeof encoding === "function" ? encoding : callback;
    if (done) queueMicrotask(done);
    return true;
  }

  process.stdout.write = write;
  process.stderr.write = write;
  return () => (total ? `log:${total}:${Number(truncated)}:` : "");
}

const execute = Effect.fnUntraced(function* (input: string, output: string) {
  // The broker supplies the assignment only after observing this boot.
  const raw = yield* Effect.tryPromise(() => readFile(input, "utf8")).pipe(
    Effect.retry({ times: 300, schedule: Schedule.spaced("100 millis") }),
  );
  const job = yield* Schema.decodeUnknownEffect(assignment)(raw);
  const summary =
    job.logRate && job.logBytes
      ? measureOutput(job.logRate, job.logBytes)
      : () => "";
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
    writeFile(output, job.token + "\n" + summary() + result, { flag: "wx" }),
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
