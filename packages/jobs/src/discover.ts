// Guest build entry point. Never import this module in the management process.
import { readFile, writeFile } from "node:fs/promises";
import { loadTaskModule } from "./modules.js";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  definition,
  hook,
  issue,
  report,
  resources,
  retryPolicy,
  taskId,
  taskModule,
} from "./contract.js";
import { definitions } from "./task.js";

const inventory = Schema.fromJsonString(Schema.Array(Schema.String));

class InvalidTask extends Schema.TaggedError<InvalidTask>()("InvalidTask", {
  error: issue,
  module: Schema.String,
}) {}

const inspectModule = Effect.fnUntraced(function* (module: string) {
  const invalid = (error: typeof issue.Type) =>
    new InvalidTask({ error, module });
  const entries = yield* Effect.tryPromise({
    try: () => loadTaskModule(module),
    catch: () => invalid("import"),
  });
  const tasks: (typeof definition.Type)[] = [];
  for (const [exportName, value] of entries) {
    if (!Predicate.isObject(value) || !definitions.has(value)) continue;
    if (!Schema.is(definition.fields.exportName)(exportName))
      return yield* invalid("exportName");
    if (!Schema.is(taskId)(value.id)) return yield* invalid("id");
    if (!Predicate.isFunction(value.run)) return yield* invalid("handler");
    if ("serialization" in value && value.serialization !== "json")
      return yield* invalid("serialization");
    const selected = yield* Schema.decodeUnknownEffect(
      Schema.UndefinedOr(resources),
      {
        onExcessProperty: "error",
      },
    )(value.resources).pipe(Effect.mapError(() => invalid("resources")));
    const retry = yield* Schema.decodeUnknownEffect(
      Schema.UndefinedOr(retryPolicy),
      { onExcessProperty: "error" },
    )(value.retry).pipe(Effect.mapError(() => invalid("retry")));
    const hooks: Pick<typeof definition.Type, "onFailure" | "onCancel"> = {};
    for (const key of ["onFailure", "onCancel"] as const) {
      if (!(key in value)) continue;
      const handler = value[key];
      if (!Predicate.isObject(handler)) return yield* invalid("hook");
      const { run, ...options } = handler;
      if (!Predicate.isFunction(run)) return yield* invalid("hook");
      const policy = yield* Schema.decodeUnknownEffect(hook, {
        onExcessProperty: "error",
      })(options).pipe(Effect.mapError(() => invalid("hook")));
      Object.assign(hooks, { [key]: policy });
    }
    if (
      Object.keys(value).some(
        (key) =>
          ![
            "id",
            "run",
            "serialization",
            "resources",
            "retry",
            "onFailure",
            "onCancel",
          ].includes(key),
      )
    ) {
      return yield* invalid("options");
    }
    tasks.push({
      module,
      exportName,
      id: value.id,
      serialization: "json",
      ...(selected ? { resources: selected } : {}),
      ...(retry ? { retry } : {}),
      ...hooks,
    });
  }
  return tasks;
});

const discover = Effect.fnUntraced(function* (input: string) {
  const raw = yield* Effect.tryPromise(() => readFile(input, "utf8"));
  const names = yield* Schema.decodeUnknownEffect(inventory)(raw);
  const tasks: (typeof definition.Type)[] = [];
  for (const module of names.filter(taskModule).sort()) {
    tasks.push(...(yield* inspectModule(module)));
  }
  return { tasks };
});

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Missing build paths");
await Effect.runPromise(
  discover(input).pipe(
    Effect.catchTag("InvalidTask", ({ error, module }) =>
      Effect.succeed({ error, module }),
    ),
    Effect.flatMap(Schema.encodeEffect(Schema.fromJsonString(report))),
    Effect.flatMap((data) =>
      Effect.tryPromise(() => writeFile(output, data, { flag: "wx" })),
    ),
  ),
);
