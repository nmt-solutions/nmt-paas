import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import semver from "semver";

const unavailable = () => new Error("Locked npm packages unavailable");
const mib = 1024 * 1024;
const entry = Schema.Struct({
  version: Schema.optionalKey(Schema.String),
  resolved: Schema.optionalKey(Schema.String),
  integrity: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.Boolean),
  inBundle: Schema.optionalKey(Schema.Boolean),
  optional: Schema.optionalKey(Schema.Boolean),
  os: Schema.optionalKey(Schema.Array(Schema.String)),
  cpu: Schema.optionalKey(Schema.Array(Schema.String)),
});
const lock = Schema.fromJsonString(
  Schema.Struct({
    lockfileVersion: Schema.Literals([2, 3]),
    packages: Schema.Record(Schema.String, entry),
  }),
);

function excludes(values: readonly string[] | undefined, target: string) {
  if (!values?.length) return false;
  if (values.includes("!" + target)) return true;
  return (
    values.some((value) => !value.startsWith("!")) && !values.includes(target)
  );
}

// Validate the whole lock before making a request. Never consult .npmrc,
// forward credentials, follow redirects or resolve a project path here.
function plan(body: string) {
  const { packages } = Schema.decodeUnknownSync(lock)(body);
  const downloads = new Map<string, string>();
  for (const [path, pkg] of Object.entries(packages)) {
    if (!/(^|\/)node_modules\//.test(path)) continue;
    const { version, resolved, integrity } = pkg;
    if (pkg.link || pkg.inBundle || resolved?.startsWith("file:")) continue;
    if (pkg.optional && (excludes(pkg.os, "linux") || excludes(pkg.cpu, "x64")))
      continue;
    const match =
      /^https:\/\/registry\.npmjs\.org\/(@[a-z0-9][a-z0-9._-]*\/)?([a-z0-9][a-z0-9._-]*)\/-\//i.exec(
        resolved ?? "",
      );
    if (
      !match ||
      !version ||
      !/^[0-9][0-9A-Za-z.+-]*$/.test(version) ||
      !semver.valid(version) ||
      !integrity ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)
    )
      throw unavailable();
    const name = match[2]!;
    const url =
      "https://registry.npmjs.org/" +
      (match[1] ?? "") +
      name +
      "/-/" +
      name +
      "-" +
      version +
      ".tgz";
    const digest = Buffer.from(integrity.slice(7), "base64");
    if (resolved !== url || "sha512-" + digest.toString("base64") !== integrity)
      throw unavailable();
    downloads.set(digest.toString("hex"), url);
    if (downloads.size > 2048) throw unavailable();
  }
  return downloads;
}

async function lockedPackages(source: string) {
  for (const name of ["npm-shrinkwrap.json", "package-lock.json"]) {
    const file = join(source, name);
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!info) continue;
    if (!info.isFile() || info.size > 4 * mib) throw unavailable();
    return plan(await readFile(file, "utf8"));
  }
  return new Map<string, string>();
}

// npm can read locked content by integrity alone. No metadata, credentials
// or shared cache crosses the boundary. Only the offline guest unpacks it.
export async function stagePackages(context: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const packages = await lockedPackages(join(context, "source"));
  if (!packages.size) return false;
  const queue = packages.entries();
  const stop = new AbortController();
  const bounded = AbortSignal.any([
    signal,
    stop.signal,
    AbortSignal.timeout(45000),
  ]);
  let remaining = 64 * mib;
  async function worker() {
    for (const [digest, url] of queue) {
      bounded.throwIfAborted();
      const response = await fetch(url, {
        signal: bounded,
        credentials: "omit",
        redirect: "error",
      });
      const length = Number(response.headers.get("content-length"));
      if (
        response.status !== 200 ||
        !response.body ||
        length > Math.min(32 * mib, remaining)
      ) {
        await response.body?.cancel();
        throw unavailable();
      }
      const chunks: Uint8Array[] = [];
      let total = 0;
      const hash = createHash("sha512");
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          remaining -= value.length;
          if (total > 32 * mib || remaining < 0) throw unavailable();
          hash.update(value);
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      if (!total || hash.digest("hex") !== digest) throw unavailable();
      bounded.throwIfAborted();
      const directory = join(
        context,
        "npm",
        "_cacache",
        "content-v2",
        "sha512",
        digest.slice(0, 2),
        digest.slice(2, 4),
      );
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        join(directory, digest.slice(4)),
        Buffer.concat(chunks, total),
        { flag: "wx", mode: 0o400 },
      );
    }
  }
  const workers = Array.from({ length: Math.min(4, packages.size) }, worker);
  try {
    await Promise.all(workers);
    bounded.throwIfAborted();
    return true;
  } catch {
    // The caller removes this context. Join all writers before cleanup.
    stop.abort();
    await Promise.allSettled(workers);
    throw unavailable();
  }
}
