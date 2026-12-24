// Guest build entry point. Never import this module in the management process.
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  definition,
  issue,
  report,
  resources,
  taskId,
  taskModule,
} from "./contract.js";
import { definitions } from "./task.js";

const inventory = Schema.fromJsonString(Schema.Array(Schema.String));

class InvalidTask extends Schema.TaggedError<InvalidTask>()("InvalidTask", {
  error: issue,
  module: Schema.String,
}) {}

function moduleEntries(
  namespace: Record<string, unknown>,
): [string, unknown][] {
  const exported = namespace["module.exports"];
  if (!Predicate.isObjectKeyword(exported) || exported !== namespace.default) {
    return Object.entries(namespace);
  }
  if (definitions.has(exported)) return [["default", exported]];

  // Node only infers some named CommonJS exports. Read the actual export
  // object once, without calling getters or descending into helper objects.
  const entries: [string, unknown][] = [];
  for (const name of Object.keys(exported)) {
    const descriptor = Object.getOwnPropertyDescriptor(exported, name);
    if (descriptor && "value" in descriptor) {
      entries.push([name, descriptor.value]);
    }
  }
  return entries;
}

const inspectModule = Effect.fnUntraced(function* (module: string) {
  const invalid = (error: typeof issue.Type) =>
    new InvalidTask({ error, module });
  const entries = yield* Effect.tryPromise({
    try: async () => {
      const path = resolve(module);
      const entry = await lstat(path);
      if (
        !entry.isFile() ||
        entry.nlink !== 1 ||
        (await realpath(path)) !== path
      ) {
        throw new Error("Unexpected task path");
      }
      return moduleEntries(
        (await import(pathToFileURL(path).href)) as Record<string, unknown>,
      );
    },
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
    if (
      Object.keys(value).some(
        (key) => !["id", "run", "serialization", "resources"].includes(key),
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
