import "server-only";
import { AwsClient } from "aws4fetch";
import { createHash } from "node:crypto";
import * as Schema from "effect/Schema";
import backups from "../config/postgres-backups.json";
import { catalog } from "./platform-catalog";

export type Manifest = { id: string; sha256: string; bytes: number };
export class StorageFailure extends Schema.TaggedError<StorageFailure>()(
  "StorageFailure",
  {
    reason: Schema.Literals([
      "missing",
      "invalid",
      "unavailable",
      "rejected",
      "uncertain",
    ]),
  },
) {}

export function digest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

export async function boundedBody(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  signal?: AbortSignal,
) {
  if (!body) throw new StorageFailure({ reason: "invalid" });
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const data = Buffer.alloc(limit);
  let length = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) return data.subarray(0, length);
      if (chunk.value.length > limit - length)
        throw new StorageFailure({ reason: "invalid" });
      data.set(chunk.value, length);
      length += chunk.value.length;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel();
  }
}

export function verify(manifest: Manifest, data: Buffer) {
  if (manifest.bytes !== data.length || manifest.sha256 !== digest(data))
    throw new StorageFailure({ reason: "invalid" });
}

function key(manifest: Manifest) {
  if (
    !Schema.is(Schema.String.check(Schema.isUUID()))(manifest.id) ||
    !Number.isSafeInteger(manifest.bytes) ||
    manifest.bytes < 1 ||
    manifest.bytes > catalog.plans.pro.maxResultBytes ||
    !/^[0-9a-f]{64}$/.test(manifest.sha256)
  )
    throw new StorageFailure({ reason: "invalid" });
  return "objects/" + manifest.id;
}

export function privateArtifacts(
  settings: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  },
  signal?: AbortSignal,
) {
  const { endpoint, bucket, accessKeyId, secretAccessKey } = settings;
  if (
    (!/^https:\/\/[a-f0-9]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
      endpoint,
    ) &&
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket === backups.bucket ||
    !accessKeyId ||
    !secretAccessKey
  )
    throw new StorageFailure({ reason: "unavailable" });
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    region: "auto",
    service: "s3",
    retries: 0,
  });
  async function request(
    method: string,
    path: string,
    body?: Buffer,
    headers: Record<string, string> = {},
  ) {
    const timeout = AbortSignal.timeout(15000);
    const response = await client
      .fetch(endpoint + "/" + bucket + "/" + path, {
        method,
        cache: "no-store",
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          ...headers,
          "x-amz-content-sha256": digest(body ?? Buffer.alloc(0)),
          ...(method === "PUT" &&
            body && {
              "Content-MD5": createHash("md5").update(body).digest("base64"),
            }),
        },
        body: body ? new Uint8Array(body) : undefined,
      })
      .catch(() => {
        throw new StorageFailure({ reason: "unavailable" });
      });
    if (
      response.status !==
      (method === "DELETE" ? 204 : headers.Range ? 206 : 200)
    ) {
      await response.body?.cancel();
      const reason =
        response.status === 404
          ? "missing"
          : response.status >= 400 && response.status < 500
            ? "rejected"
            : "unavailable";
      throw new StorageFailure({ reason });
    }
    return response;
  }

  async function read(manifest: Manifest) {
    const path = key(manifest);
    const length = String(manifest.bytes);
    const head = await request("HEAD", path);
    if (head.headers.get("content-length") !== length)
      throw new StorageFailure({ reason: "invalid" });
    const range = "0-" + (manifest.bytes - 1);
    const response = await request("GET", path, undefined, {
      Range: "bytes=" + range,
    });
    if (
      response.headers.get("content-length") !== length ||
      response.headers.get("content-range") !==
        "bytes " + range + "/" + length ||
      response.headers.has("content-encoding")
    ) {
      await response.body?.cancel();
      throw new StorageFailure({ reason: "invalid" });
    }
    const data = await boundedBody(response.body, manifest.bytes);
    verify(manifest, data);
    return data;
  }

  const partSize = 5 * 1024 * 1024;
  async function xml(response: Response) {
    return (await boundedBody(response.body, 65536)).toString("utf8");
  }
  async function multipart(path: string, data: Buffer) {
    const init = await xml(await request("POST", path + "?uploads="));
    const id = /<UploadId>([A-Za-z0-9+_./=-]{1,2048})<\/UploadId>/.exec(
      init,
    )?.[1];
    if (!id) throw new StorageFailure({ reason: "uncertain" });
    const upload = path + "?uploadId=" + encodeURIComponent(id);
    const parts: string[] = [];
    let completing = false;
    try {
      for (let offset = 0; offset < data.length; offset += partSize) {
        const number = parts.length + 1;
        const response = await request(
          "PUT",
          upload + "&partNumber=" + number,
          data.subarray(offset, offset + partSize),
        );
        await response.body?.cancel();
        const tag = response.headers.get("etag");
        if (!tag || !/^"[a-fA-F0-9]{32}"$/.test(tag))
          throw new StorageFailure({ reason: "invalid" });
        parts.push(
          "<Part><PartNumber>" +
            number +
            "</PartNumber><ETag>" +
            tag +
            "</ETag></Part>",
        );
      }
      const body = Buffer.from(
        "<CompleteMultipartUpload>" +
          parts.join("") +
          "</CompleteMultipartUpload>",
      );
      completing = true;
      const result = await xml(
        await request("POST", upload, body, {
          "Content-Type": "application/xml",
          "If-None-Match": "*",
        }),
      );
      if (/<Error[\s>]/.test(result))
        throw new StorageFailure({ reason: "rejected" });
      if (!/<CompleteMultipartUploadResult[\s/>]/.test(result))
        throw new StorageFailure({ reason: "uncertain" });
    } catch (error) {
      await request("DELETE", upload).catch(() => {
        throw new StorageFailure({ reason: "uncertain" });
      });
      // A completion may win a race with abort. Preserve the reservation
      // and verify the object even when the abort itself was acknowledged.
      const rejected =
        error instanceof StorageFailure && error.reason === "rejected";
      throw new StorageFailure({
        reason: completing && !rejected ? "uncertain" : "rejected",
      });
    }
  }

  return {
    read,
    async publish(manifest: Manifest, data: Buffer) {
      verify(manifest, data);
      const path = key(manifest);
      try {
        if (data.length > partSize) await multipart(path, data);
        else {
          const response = await request("PUT", path, data, {
            "If-None-Match": "*",
          });
          await response.body?.cancel();
        }
      } catch (error) {
        if (error instanceof StorageFailure && error.reason === "rejected")
          throw error;
        // A lost PUT or completion response can follow a committed write.
        // The manifest is the only proof of success. Never repeat the write.
      }
      await read(manifest).catch(() => {
        throw new StorageFailure({ reason: "uncertain" });
      });
    },
    async remove(manifest: Manifest) {
      const path = key(manifest);
      const prefix = encodeURIComponent(path);
      const list = () => request("GET", "?uploads=&prefix=" + prefix).then(xml);
      const pending = await list();
      for (const item of pending.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
        const entry = item[1]!;
        const id = /<UploadId>([A-Za-z0-9+_./=-]{1,2048})<\/UploadId>/.exec(
          entry,
        )?.[1];
        if (!id || !entry.includes("<Key>" + path + "</Key>"))
          throw new StorageFailure({ reason: "uncertain" });
        await request("DELETE", path + "?uploadId=" + encodeURIComponent(id));
      }
      const remaining = await list();
      if (
        !remaining.includes("<IsTruncated>false</IsTruncated>") ||
        remaining.includes("<Upload>")
      )
        throw new StorageFailure({ reason: "uncertain" });
      await request("DELETE", path);
      const objects = await xml(
        await request("GET", "?list-type=2&prefix=" + prefix),
      );
      if (
        !objects.includes("<KeyCount>0</KeyCount>") ||
        !objects.includes("<IsTruncated>false</IsTruncated>")
      )
        throw new StorageFailure({ reason: "uncertain" });
    },
  };
}
