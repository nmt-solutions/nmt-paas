import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";
import semver from "semver";
import images from "../../config/node-images.json" with { type: "json" };

const releaseKeys =
  "https://raw.githubusercontent.com/nodejs/release-keys/aa9c60e03ede6da1e133786ee621a6083b3a5e71/gpg/pubring.kbx";
const keyDigest =
  "2d5a087531d38843270f5e42961fb930f67f577d9c99028c05afce1c4e2ffe21";
const advisories =
  "https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json";
const dist = "https://nodejs.org/dist/";
const unavailable = () => new Error("Node.js release unavailable");
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export class UnsafeNode extends Error {}

export function validNodeRequest(value: string) {
  if (
    !value.trim() ||
    value.length > 128 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
  )
    return false;
  return (
    /^(node|latest|lts\/(\*|[a-z]+))$/i.test(value) ||
    semver.validRange(value) !== null
  );
}

// Only regular files from the validated service root can select a release.
// Never evaluate nvm shell expressions or read a parent workspace.
async function optionalFile(path: string, limit: number) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!info) return undefined;
  if (!info.isFile() || info.size > limit) throw unavailable();
  return readFile(path, "utf8");
}

const pkg = Schema.fromJsonString(
  Schema.Struct({
    engines: Schema.optionalKey(
      Schema.Struct({ node: Schema.optionalKey(Schema.String) }),
    ),
  }),
);

export async function requestedNode(root: string, override?: string) {
  let value = override;
  for (const file of [".node-version", ".nvmrc"]) {
    if (value !== undefined) break;
    value = await optionalFile(join(root, file), 1024);
  }
  if (value === undefined) {
    const body = await optionalFile(join(root, "package.json"), 1024 * 1024);
    if (body === undefined) return undefined;
    value = Schema.decodeUnknownSync(pkg)(body).engines?.node;
  }
  if (value === undefined) return undefined;
  const request = value.trim();
  if (!validNodeRequest(request)) throw unavailable();
  return request;
}

const releaseIndex = Schema.Array(
  Schema.Struct({
    version: Schema.String,
    files: Schema.Array(Schema.String),
    lts: Schema.Union([Schema.String, Schema.Boolean]),
  }),
);

export function selectNode(
  request: string,
  releases: typeof releaseIndex.Type,
) {
  if (!validNodeRequest(request)) throw unavailable();
  const alias = request.toLowerCase();
  const lts = alias.startsWith("lts/") ? alias.slice(4) : undefined;
  const range = lts || alias === "node" || alias === "latest" ? "*" : request;
  const versions = releases
    .filter(
      (release) =>
        /^v\d+\.\d+\.\d+$/.test(release.version) &&
        release.files.includes("linux-x64") &&
        (!lts ||
          (typeof release.lts === "string" &&
            (lts === "*" || release.lts.toLowerCase() === lts))),
    )
    .map((release) => release.version.slice(1));
  const version = semver.maxSatisfying(versions, range);
  if (!version) throw unavailable();
  return version;
}

const advisory = Schema.Struct({
  severity: Schema.String,
  vulnerable: Schema.String,
  patched: Schema.String,
});
const advisoryIndex = Schema.Record(Schema.String, advisory);

// The upstream binary is not a Wolfi package. Check Node core independently
// of the normal dependency and final OCI scans.
export function checkAdvisories(
  version: string,
  issues: readonly (typeof advisory.Type)[],
) {
  if (!issues.length) throw unavailable();
  for (const issue of issues) {
    if (!["high", "critical"].includes(issue.severity)) continue;
    if (
      semver.satisfies(version, issue.vulnerable) &&
      !semver.satisfies(version, issue.patched)
    ) {
      throw new UnsafeNode();
    }
  }
}

export function verifiedArchive(sums: string, name: string, bytes: Buffer) {
  const expected = sums
    .split("\n")
    .filter((line) => line.slice(64) === "  " + name);
  const digest = sha(bytes);
  if (expected.length !== 1 || expected[0]?.slice(0, 64) !== digest)
    throw unavailable();
  return digest;
}

async function download(url: string, limit: number, signal: AbortSignal) {
  const response = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    signal,
  });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > limit
  ) {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw unavailable();
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, length);
}

async function signedChecksums(url: string, signal: AbortSignal) {
  const keys = await download(releaseKeys, 256 * 1024, signal);
  if (sha(keys) !== keyDigest) throw unavailable();
  const sums = await download(url, 256 * 1024, signal);
  const signature = await download(url + ".sig", 16384, signal);
  const root = await mkdtemp(join(tmpdir(), "nmt-node-"));
  try {
    for (const [file, data] of Object.entries({
      "node.kbx": keys,
      sums,
      signature,
    })) {
      await writeFile(join(root, file), data, { flag: "wx", mode: 0o600 });
    }
    await promisify(execFile)(
      "/usr/bin/gpgv",
      ["--keyring", join(root, "node.kbx"), "signature", "sums"],
      {
        cwd: root,
        env: Object.create(null),
        signal,
        timeout: 5000,
        windowsHide: true,
      },
    );
    return sums.toString("utf8");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export type NodeRuntime = { version: string; digest: string };

async function copyRuntime(
  context: string,
  version: string,
  bytes: Buffer,
  signal: AbortSignal,
) {
  // Read only these signed members to stdout. Never unpack a tree onto the
  // management VM or run a downloaded executable there. The base supplies
  // its independently updated npm, so old bundled tools cannot shadow it.
  const directory = await mkdtemp(join(tmpdir(), "nmt-distribution-"));
  try {
    await writeFile(join(directory, "node.tar.gz"), bytes, {
      mode: 0o400,
      flag: "wx",
      signal,
    });
    for (const [member, file, limit] of [
      ["bin/node", "node", 192 * 1024 * 1024],
      ["LICENSE", "node-license", 4 * 1024 * 1024],
    ] as const) {
      const path = "node-v" + version + "-linux-x64/" + member;
      const { stdout } = await promisify(execFile)(
        "/usr/bin/tar",
        ["-xzOf", "node.tar.gz", "--", path],
        {
          cwd: directory,
          env: Object.create(null),
          signal,
          timeout: 15000,
          maxBuffer: limit,
          encoding: "buffer",
          windowsHide: true,
        },
      );
      if (!stdout.length) throw unavailable();
      await writeFile(join(context, file), stdout, {
        flag: "wx",
        mode: 0o400,
        signal,
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function stageNode(
  context: string,
  override: string | undefined,
  signal: AbortSignal,
): Promise<NodeRuntime | undefined> {
  const request = await requestedNode(join(context, "source"), override);
  if (!request || semver.valid(request) === images.defaultVersion) return;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  const index = await download(dist + "index.json", 4 * 1024 * 1024, bounded);
  const version = selectNode(
    request,
    Schema.decodeUnknownSync(Schema.fromJsonString(releaseIndex))(
      index.toString("utf8"),
    ),
  );
  if (version === images.defaultVersion) return;
  const report = await download(advisories, 4 * 1024 * 1024, bounded);
  const issues = Schema.decodeUnknownSync(Schema.fromJsonString(advisoryIndex))(
    report.toString("utf8"),
  );
  checkAdvisories(version, Object.values(issues));
  // Only a normalized, published numeric version can enter a URL.
  const url = dist + "v" + version + "/";
  const name = "node-v" + version + "-linux-x64.tar.gz";
  const sums = await signedChecksums(url + "SHASUMS256.txt", bounded);
  const bytes = await download(url + name, 96 * 1024 * 1024, bounded);
  const digest = verifiedArchive(sums, name, bytes);
  await copyRuntime(context, version, bytes, bounded);
  return { version, digest };
}
