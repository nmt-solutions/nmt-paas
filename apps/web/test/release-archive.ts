import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import type { Readable } from "node:stream";

const { pack } = createRequire(import.meta.url)("tar-stream") as {
  pack(): Readable & {
    entry(header: object, content?: Buffer): void;
    finalize(): void;
  };
};

export async function archive(
  entries: {
    name: string;
    content?: string | Buffer;
    type?: string;
    linkname?: string;
  }[],
) {
  const tar = pack();
  const output = buffer(tar);
  for (const { content, ...entry } of entries) {
    tar.entry({ ...entry, mtime: new Date(0) }, Buffer.from(content ?? ""));
  }
  tar.finalize();
  return output;
}

const digest = (data: Buffer) =>
  "sha256:" + createHash("sha256").update(data).digest("hex");

export async function exportImage(
  root: string,
  message: string,
  leak?: { target: "layer" | "cache" | "config" | "link"; value: Buffer },
  discovery?: Buffer,
) {
  const files: { name: string; content: Buffer }[] = [];
  function blob(mediaType: string, content: Buffer) {
    const hash = digest(content);
    const name = "blobs/sha256/" + hash.slice(7);
    if (!files.some((entry) => entry.name === name))
      files.push({ name, content });
    return {
      mediaType: "application/vnd.oci." + mediaType,
      digest: hash,
      size: content.length,
    };
  }
  const initial = await archive([
    ...(leak?.target === "link"
      ? [{ name: "app", type: "symlink", linkname: "other" }]
      : []),
    {
      name: leak?.target === "link" ? "other/output" : "app/output",
      content: leak?.target === "layer" ? leak.value : "old",
    },
  ]);
  const final = await archive([
    { name: "app/output", content: message },
    ...(discovery ? [{ name: "nmt/tasks.json", content: discovery }] : []),
  ]);
  const layers = [initial, final].map((raw) =>
    blob("image.layer.v1.tar+gzip", gzipSync(raw)),
  );
  const config = blob(
    "image.config.v1+json",
    Buffer.from(
      JSON.stringify({
        os: "linux",
        architecture: "amd64",
        rootfs: { type: "layers", diff_ids: [digest(initial), digest(final)] },
        config: {
          Labels: {
            name: leak?.target === "config" ? leak.value.toString() : "store",
          },
        },
      }),
    ),
  );
  const manifest = blob(
    "image.manifest.v1+json",
    Buffer.from(
      JSON.stringify({
        schemaVersion: 2,
        mediaType: "application/vnd.oci.image.manifest.v1+json",
        config,
        layers,
      }),
    ),
  );
  files.push({
    name: "oci-layout",
    content: Buffer.from('{"imageLayoutVersion":"1.0.0"}'),
  });
  files.push({
    name: "index.json",
    content: Buffer.from(
      JSON.stringify({ schemaVersion: 2, manifests: [manifest] }),
    ),
  });
  const output = await archive(files);
  await writeFile(join(root, "export.oci"), output);
  const cache = join(root, "cache", "content", "blobs", "sha256");
  await mkdir(cache, { recursive: true });
  const cached = gzipSync(
    await archive([
      {
        name: "build/output",
        content: leak?.target === "cache" ? leak.value : "cached",
      },
    ]),
  );
  await writeFile(join(cache, digest(cached).slice(7)), cached);
  return {
    image: manifest.digest,
    bytes: output.length,
    unpacked: initial.length + final.length,
  };
}
