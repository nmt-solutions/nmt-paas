import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as Schema from "effect/Schema";
import { taskModule } from "../contract.js";

const packages = Schema.optionalKey(
  Schema.Record(
    Schema.String.check(Schema.isPattern(/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/)),
    Schema.String,
  ),
);
const manifest = Schema.fromJsonString(
  Schema.Struct({
    dependencies: packages,
    optionalDependencies: packages,
    peerDependencies: packages,
  }),
);

// Only follow installed runtime packages. Granting read access to node_modules
// itself would expose workspace links back to a service's data and .env files.
async function installed(root: string, name: string) {
  for (
    let folder = root;
    folder !== dirname(folder);
    folder = dirname(folder)
  ) {
    const path = join(folder, "node_modules", name);
    const entry = await lstat(path).catch(() => undefined);
    if (!entry) continue;
    if (entry.isDirectory() && (await realpath(path)) === path) return path;
    return;
  }
}

export async function snapshot(directory: string) {
  const cwd = join(directory, "service");
  const modules: string[] = [];
  const copies = new Map<string, string>();
  async function copySource(root: string, target: string, folder = "") {
    const entries = await readdir(join(root, folder), { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const name = folder + entry.name;
      if (entry.isDirectory()) {
        if (join(root, name) !== directory)
          await copySource(root, target, name + "/");
        continue;
      }
      const code = /\.[cm]?[jt]s$/.test(name) || entry.name === "package.json";
      if (!entry.isFile() || !code) continue;
      const file = join(root, name);
      if ((await lstat(file)).nlink !== 1) throw new Error("Linked source");
      await mkdir(dirname(join(target, name)), { recursive: true });
      await copyFile(file, join(target, name));
      if (target === cwd && taskModule(name)) modules.push(name);
    }
  }

  async function copyPackage(root: string, target: string) {
    await copySource(root, target);
    const content = await readFile(join(target, "package.json"), "utf8").catch(
      () => "{}",
    );
    const details = await Schema.decodeUnknownPromise(manifest)(content);
    const names = Object.keys({
      ...details.dependencies,
      ...details.optionalDependencies,
      ...details.peerDependencies,
    });
    for (const name of names) {
      if (name === "@nmt/jobs") continue;
      const source = await installed(root, name);
      if (!source) continue;
      const destination = join(target, "node_modules", name);
      const existing = copies.get(source);
      if (existing) {
        await mkdir(dirname(destination), { recursive: true });
        await symlink(existing, destination, "junction");
      } else {
        copies.set(source, destination);
        await copyPackage(source, destination);
      }
    }
  }

  const root = await realpath(".");
  await copyPackage(root, cwd);

  // Both the guest entry points and the task must use the same SDK instance.
  const sdk = join(directory, "node_modules/@nmt/jobs/dist");
  await copySource(resolve(import.meta.dirname, ".."), sdk);
  await copyFile(
    resolve(import.meta.dirname, "../../package.json"),
    join(sdk, "../package.json"),
  );
  const effect = dirname(fileURLToPath(import.meta.resolve("effect")));
  const library = join(directory, "node_modules/effect");
  await mkdir(library);
  await copyFile(
    join(effect, "../package.json"),
    join(library, "package.json"),
  );
  await symlink(effect, join(library, "dist"), "junction");
  return {
    cwd,
    modules,
    sdk,
    reads: [directory, effect, join(effect, "../package.json")],
  };
}
