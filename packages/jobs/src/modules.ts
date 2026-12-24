// Guest-only module loader shared by discovery and execution.
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Predicate from "effect/Predicate";
import { definitions } from "./task.js";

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

export async function loadTaskModule(module: string) {
  const path = resolve(module);
  const entry = await lstat(path);
  if (!entry.isFile() || entry.nlink !== 1 || (await realpath(path)) !== path) {
    throw new Error("Unexpected task path");
  }
  return moduleEntries(
    (await import(pathToFileURL(path).href)) as Record<string, unknown>,
  );
}
