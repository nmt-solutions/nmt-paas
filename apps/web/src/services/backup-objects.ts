import "server-only";
import { AwsClient } from "aws4fetch";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import type {
  PostgresArchive as ArchiveManifest,
  WalBatch,
} from "@repo/database/schema";
import artifacts from "../config/artifacts.json";
import { catalog } from "./platform-catalog";
import type { DatabaseScope } from "./postgres";

export type ArchiveIdentity = DatabaseScope & {
  volumeId: string;
  id: string;
} & ({ kind: "manual" | "scheduled" } | { kind: "wal"; batch: WalBatch });

export class BackupSpaceFull extends Error {}
export class RecoveryKeyUnavailable extends Error {}
export class UnknownUpload extends Error {
  constructor() {
    super("Upload outcome unknown");
  }
}

const chunkSize = 8 * 1024 * 1024;
const overhead = 12 + 16;
const parts = (length: number) => Math.ceil(length / chunkSize);
const storedBytes = (length: number) => length + overhead * parts(length);
// Even the smallest nonempty archive needs a nonce and an authentication tag.
export const minimumArchiveBytes = storedBytes(1);
const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

function context(scope: ArchiveIdentity, manifest: ArchiveManifest) {
  if (
    !Number.isSafeInteger(manifest.length) ||
    manifest.length <= 0 ||
    manifest.bytes !== storedBytes(manifest.length) ||
    manifest.bytes > catalog.plans.pro.maxBackupObjectBytes ||
    !/^[a-f0-9]{64}$/.test(manifest.sha256)
  )
    throw new Error("Invalid archive metadata");
  return hash(
    JSON.stringify([
      "nmt-pg-v1",
      scope.ownerId,
      scope.projectId,
      scope.environmentId,
      scope.serviceId,
      scope.volumeId,
      scope.requestId,
      scope.executionId,
      scope.id,
      scope.kind,
      ...(scope.kind === "wal"
        ? [
            scope.batch.systemId,
            scope.batch.timeline,
            scope.batch.first,
            scope.batch.next,
            scope.batch.through,
            scope.batch.closedAt,
            scope.batch.changes,
          ]
        : []),
      manifest.keyVersion,
      manifest.length,
      manifest.sha256,
    ]),
  );
}

async function readExactly(response: Response, length: number) {
  if (
    !response.body ||
    Number(response.headers.get("content-length")) !== length
  ) {
    await response.body?.cancel();
    throw new Error("Unexpected object length");
  }
  const reader = response.body.getReader();
  const result = Buffer.alloc(length);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > length)
        throw new Error("Oversized object");
      result.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== length) throw new Error("Incomplete object");
    return result;
  } finally {
    await reader.cancel();
  }
}

// Immutable, independently authenticated chunks keep each operation bounded.
// No multipart state, bucket policies, provider key service or public URLs.
export function privateBackupStore(
  settings: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  },
  keys: Record<string, string>,
  signal?: AbortSignal,
) {
  const { endpoint, bucket, accessKeyId, secretAccessKey } = settings;
  if (
    !/^https:\/\/[a-f0-9]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
      endpoint,
    ) &&
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)
  )
    throw new Error("Invalid backup endpoint");
  if (
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    bucket === artifacts.bucket ||
    !accessKeyId ||
    !secretAccessKey
  )
    throw new Error("Missing backup connection");
  if (
    Object.values(keys).some(
      (root) => root.toLowerCase() === secretAccessKey.toLowerCase(),
    )
  )
    throw new RecoveryKeyUnavailable();
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    region: "auto",
    service: "s3",
    retries: 0,
  });

  async function request(
    method: "PUT" | "GET" | "DELETE" | "HEAD",
    prefix: string,
    index: number,
    body?: Buffer,
  ) {
    const timeout = AbortSignal.timeout(30_000);
    const response = await client
      .fetch([endpoint, bucket, "pg", prefix, index].join("/"), {
        method,
        redirect: "error",
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { "x-amz-content-sha256": hash(body ?? "") },
        body: body ? new Uint8Array(body) : undefined,
      })
      .catch(() => {
        if (method === "PUT") throw new UnknownUpload();
        throw new Error("Private archive unavailable");
      });
    // HEAD is used only to prove absence after removal. A permission error
    // or a still-readable part keeps the entire reservation.
    const expected = method === "HEAD" ? 404 : method === "DELETE" ? 204 : 200;
    if (response.status !== expected) {
      await response.body?.cancel();
      if (response.status === 507) throw new BackupSpaceFull();
      if (method === "PUT" && response.status >= 500) throw new UnknownUpload();
      throw new Error("Private archive unavailable");
    }
    return response;
  }

  function derive(prefix: string, version: string) {
    const key = keys[version];
    if (!key || !/^[0-9a-f]{64}$/i.test(key))
      throw new RecoveryKeyUnavailable();
    return Buffer.from(
      hkdfSync("sha256", Buffer.from(key, "hex"), prefix, "nmt-pg-v1", 32),
    );
  }

  // A version can be accidentally reissued with a different root. Keep a
  // verifier of the per-archive subkey in the private manifest, never R2.
  const keyCheck = (key: Buffer) =>
    createHmac("sha256", key).update("nmt-pg-key-check-v1").digest("hex");
  return {
    requireKey(scope: ArchiveIdentity, manifest: ArchiveManifest) {
      const key = derive(context(scope, manifest), manifest.keyVersion);
      try {
        if (manifest.keyCheck && keyCheck(key) !== manifest.keyCheck)
          throw new RecoveryKeyUnavailable();
      } finally {
        key.fill(0);
      }
    },
    async publish(
      scope: ArchiveIdentity,
      file: string,
      keyVersion: string,
      reserve: (manifest: ArchiveManifest) => Promise<void>,
    ) {
      const { size: length } = await stat(file);
      if (storedBytes(length) > catalog.plans.pro.maxBackupObjectBytes)
        throw new BackupSpaceFull();
      const digest = createHash("sha256");
      for await (const data of createReadStream(file, { signal }))
        digest.update(data);
      const manifest: ArchiveManifest = {
        keyVersion,
        length,
        bytes: storedBytes(length),
        sha256: digest.digest("hex"),
      };
      const prefix = context(scope, manifest);
      const key = derive(prefix, keyVersion);
      try {
        manifest.keyCheck = keyCheck(key);
        await reserve(manifest);
        let index = 0;
        for await (const part of createReadStream(file, {
          highWaterMark: chunkSize,
          signal,
        })) {
          if (part.length !== Math.min(chunkSize, length - index * chunkSize))
            throw new Error("Archive changed");
          const nonce = randomBytes(12);
          const cipher = createCipheriv("aes-256-gcm", key, nonce);
          cipher.setAAD(Buffer.from(prefix + "/" + index));
          const object = Buffer.concat([
            nonce,
            cipher.update(part),
            cipher.final(),
            cipher.getAuthTag(),
          ]);
          const response = await request("PUT", prefix, index, object);
          await response.body?.cancel();
          index++;
        }
        if (index !== parts(length)) throw new Error("Incomplete upload");
        return manifest;
      } finally {
        key.fill(0);
      }
    },

    async read(
      scope: ArchiveIdentity,
      manifest: ArchiveManifest,
      destination: string,
    ) {
      const prefix = context(scope, manifest);
      const key = derive(prefix, manifest.keyVersion);
      const digest = createHash("sha256");
      const file = await open(destination, "wx", 0o600);
      try {
        for (let index = 0; index < parts(manifest.length); index++) {
          const length = Math.min(
            chunkSize,
            manifest.length - index * chunkSize,
          );
          const object = await readExactly(
            await request("GET", prefix, index),
            length + overhead,
          );
          const decipher = createDecipheriv(
            "aes-256-gcm",
            key,
            object.subarray(0, 12),
          );
          decipher.setAAD(Buffer.from(prefix + "/" + index));
          decipher.setAuthTag(object.subarray(-16));
          const data = Buffer.concat([
            decipher.update(object.subarray(12, -16)),
            decipher.final(),
          ]);
          digest.update(data);
          await file.writeFile(data);
        }
        if (digest.digest("hex") !== manifest.sha256)
          throw new Error("Archive mismatch");
      } catch (error) {
        await file.close();
        await rm(destination, { force: true });
        throw error;
      } finally {
        key.fill(0);
        await file.close();
      }
    },

    async remove(scope: ArchiveIdentity, manifest: ArchiveManifest) {
      const prefix = context(scope, manifest);
      for (let index = 0; index < parts(manifest.length); index++) {
        await request("DELETE", prefix, index);
        await request("HEAD", prefix, index);
      }
    },
  };
}
