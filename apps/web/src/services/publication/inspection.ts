import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import * as Schema from "effect/Schema";
import { report } from "@nmt/jobs/contract";
import { readArchive } from "./archive";

const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const descriptor = Schema.Struct({
  digest,
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  mediaType: Schema.String,
  urls: Schema.optionalKey(Schema.Never),
  data: Schema.optionalKey(Schema.Never),
});
const indexSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  manifests: Schema.Tuple([descriptor]),
});
const manifestType = "application/vnd.oci.image.manifest.v1+json";
export const manifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  mediaType: Schema.Literal(manifestType),
  config: descriptor,
  layers: Schema.Array(descriptor).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
  ),
  subject: Schema.optionalKey(Schema.Never),
});
const imageConfig = Schema.Struct({
  os: Schema.Literal("linux"),
  architecture: Schema.Literal("amd64"),
  rootfs: Schema.Struct({
    type: Schema.Literal("layers"),
    diff_ids: Schema.Array(digest),
  }),
});

export function sha256(data: Buffer) {
  return "sha256:" + createHash("sha256").update(data).digest("hex");
}

// Trivy reads OCI layouts as directories. Materialize only the verified
// descriptors under digest-derived names, never the guest's tar paths.
export async function scannerLayout(
  root: string,
  output: Awaited<ReturnType<typeof inspectOutput>>,
) {
  const layout = join(root, "scan");
  const directory = join(layout, "blobs", "sha256");
  await mkdir(layout, { mode: 0o700 });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const options = { mode: 0o600, flag: "wx" };
  const blobs = new Map(output.blobs);
  blobs.set(output.image, output.manifest);
  for (const [digest, contents] of blobs) {
    if (sha256(contents) !== digest) reject();
    await writeFile(join(directory, digest.slice(7)), contents, options);
  }
  const index = {
    schemaVersion: 2,
    manifests: [
      {
        mediaType: manifestType,
        digest: output.image,
        size: output.manifest.length,
      },
    ],
  };
  await writeFile(
    join(layout, "oci-layout"),
    '{"imageLayoutVersion":"1.0.0"}',
    options,
  );
  await writeFile(join(layout, "index.json"), JSON.stringify(index), options);
  return layout;
}

export class SecretDetected extends Error {
  constructor() {
    super("Secret detected");
  }
}

function reject(): never {
  throw new Error("Invalid build output");
}

function check(data: Buffer, markers: Buffer[]) {
  if (markers.some((marker) => data.includes(marker)))
    throw new SecretDetected();
}

function json<T>(
  bytes: Buffer,
  schema: Schema.Decoder<T>,
  markers: Buffer[],
  strict = false,
) {
  if (bytes.length > 4194304) reject();
  const parsed: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    (key, value: unknown) => {
      // Labels and history may contain JSON-escaped quotes or line breaks.
      check(Buffer.from(key), markers);
      if (typeof value === "string") check(Buffer.from(value), markers);
      return value;
    },
  );
  return Schema.decodeUnknownSync(schema)(
    parsed,
    strict ? { onExcessProperty: "error" } : {},
  );
}

// The collector hands over a frozen private snapshot after excluding guest
// writers. Never traverse a guest link or accept a hard link to another file.
async function sealedFile(path: string, limit: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit) reject();
  const bytes = await readFile(path);
  if (bytes.length !== info.size) reject();
  return bytes;
}

async function inspectCache(path: string, limit: number, markers: Buffer[]) {
  let remaining = limit;
  let count = 0;
  let files = 0;
  async function visit(directory: string, depth: number) {
    if (depth > 128 || !(await lstat(directory)).isDirectory()) reject();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++count > 100000) reject();
      check(Buffer.from(entry.name), markers);
      const child = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(child, depth + 1);
        continue;
      }
      if (!entry.isFile()) reject();
      const data = await sealedFile(child, remaining);
      remaining -= data.length;
      check(data, markers);
      if (data.length > 0) files++;
      if (data[0] === 31 && data[1] === 139) {
        const expanded = gunzipSync(data, { maxOutputLength: remaining });
        remaining -= expanded.length;
        check(expanded, markers);
      }
    }
  }
  await visit(path, 0);
  if (!files) reject();
}

export async function inspectOutput(
  root: string,
  limits: { archiveLimit: number; unpackedLimit: number },
  markers: Buffer[],
  job = false,
) {
  if (!markers.length || markers.some((item) => item.length === 0)) reject();
  if (!(await lstat(root)).isDirectory()) reject();
  const raw = await sealedFile(join(root, "export.oci"), limits.archiveLimit);
  check(raw, markers);
  const entries = readArchive(raw);
  function take(name: string) {
    const entry = entries.get(name);
    if (!entry) return reject();
    entries.delete(name);
    return entry.data;
  }
  json(
    take("oci-layout"),
    Schema.Struct({ imageLayoutVersion: Schema.Literal("1.0.0") }),
    markers,
  );
  const [reference] = json(take("index.json"), indexSchema, markers).manifests;
  const blobs = new Map<string, Buffer>();
  function blob(item: typeof descriptor.Type) {
    // Identical BuildKit layers share one archive member. Validate each
    // descriptor and still inspect and charge every occurrence below.
    const content =
      blobs.get(item.digest) ?? take("blobs/sha256/" + item.digest.slice(7));
    if (content.length !== item.size || sha256(content) !== item.digest)
      reject();
    blobs.set(item.digest, content);
    return content;
  }
  if (reference.mediaType !== manifestType) reject();
  const manifest = blob(reference);
  blobs.delete(reference.digest);
  const { config, layers } = json(manifest, manifestSchema, markers);
  if (config.mediaType !== "application/vnd.oci.image.config.v1+json") reject();
  const { rootfs } = json(blob(config), imageConfig, markers);
  if (layers.length !== rootfs.diff_ids.length) reject();
  let unpacked = 0;
  let discovery: typeof report.Type | undefined;
  const layerLinks = new Set<string>();
  for (const [i, layer] of layers.entries()) {
    const bytes = blob(layer);
    const type = "application/vnd.oci.image.layer.v1.tar";
    if (layer.mediaType !== type && layer.mediaType !== type + "+gzip")
      reject();
    const contents =
      layer.mediaType === type
        ? bytes
        : gunzipSync(bytes, {
            maxOutputLength: limits.unpackedLimit - unpacked,
          });
    unpacked += contents.length;
    if (
      unpacked > limits.unpackedLimit ||
      sha256(contents) !== rootfs.diff_ids[i]
    )
      reject();
    check(contents, markers);
    const files = readArchive(contents, layerLinks);
    // Read the final guest step from the same measured layers we publish.
    // Never follow links, accept an earlier layer or extract onto management.
    if (job && i === layers.length - 1) {
      const entry = files.get("nmt/tasks.json");
      if (!entry || entry.link) reject();
      discovery = json(entry.data, report, markers, true);
    }
  }
  // BuildKit can include a Docker compatibility index. Never publish it.
  entries.delete("manifest.json");
  if (entries.size) reject();
  await inspectCache(join(root, "cache"), limits.unpackedLimit, markers);
  return {
    discovery,
    image: reference.digest,
    bytes: raw.length,
    unpacked,
    manifest,
    blobs,
  };
}
