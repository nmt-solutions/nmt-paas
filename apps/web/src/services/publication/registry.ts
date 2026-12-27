import * as Schema from "effect/Schema";
import { sha256, manifestSchema, type inspectOutput } from "./inspection";

export function imagePartition(target: {
  ownerId: string;
  projectId: number;
  environmentId: string;
  serviceId: string;
}) {
  return sha256(
    Buffer.from(
      JSON.stringify([
        target.ownerId,
        target.projectId,
        target.environmentId,
        target.serviceId,
      ]),
    ),
  ).slice(7);
}

// Management supplies a short-lived, repository-scoped Distribution client.
// No authorization header, upload location or provider error leaves this adapter.
export type RegistryRequest = (
  url: URL,
  method: string,
  bytes?: Buffer,
  contentType?: string,
) => Promise<Response>;
const registry = "https://ghcr.io";
const invalid = () => new Error("Publication unconfirmed");

export function registryClient(
  bearer: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
  scope: { partition: string; role: "publisher" | "reader" },
): RegistryRequest {
  const prefix = "/v2/nmt-solutions/service-" + scope.partition + "/";
  return async (url, method, bytes, contentType) => {
    const read = method === "GET" || method === "HEAD";
    const write =
      scope.role === "publisher" && (method === "POST" || method === "PUT");
    if (
      !bearer ||
      !/^[a-f0-9]{64}$/.test(scope.partition) ||
      (!read && !write) ||
      url.origin !== registry ||
      url.username ||
      url.password ||
      url.hash ||
      !url.pathname.startsWith(prefix) ||
      url.pathname.includes("%")
    )
      throw invalid();
    return request(url, {
      method,
      body: bytes ? new Uint8Array(bytes) : undefined,
      headers: {
        Authorization: "Bearer " + bearer,
        Accept: "application/vnd.oci.image.manifest.v1+json",
        ...(contentType ? { "Content-Type": contentType } : {}),
      },
      redirect: "error",
      cache: "no-store",
      signal,
    });
  };
}

export async function publishManifest(
  request: RegistryRequest,
  partition: string,
  output: Awaited<ReturnType<typeof inspectOutput>>,
  authorizeManifest: () => Promise<void>,
) {
  if (!/^[0-9a-f]{64}$/.test(partition)) throw invalid();
  const base = new URL(
    "/v2/nmt-solutions/service-" + partition + "/",
    registry,
  );
  const uploads = new URL("blobs/uploads/", base);
  for (const [digest, bytes] of output.blobs) {
    const existing = await request(new URL("blobs/" + digest, base), "HEAD");
    if (
      existing.status === 200 &&
      existing.headers.get("docker-content-digest") === digest
    )
      continue;
    if (existing.status !== 404) throw invalid();
    const start = await request(uploads, "POST");
    const location = start.headers.get("location");
    if (start.status !== 202 || !location) throw invalid();
    const url = new URL(location, uploads);
    if (
      url.origin !== registry ||
      url.username ||
      url.password ||
      url.hash ||
      !url.pathname.startsWith(uploads.pathname) ||
      !/^[a-zA-Z0-9._-]+$/.test(url.pathname.slice(uploads.pathname.length))
    )
      throw invalid();
    url.searchParams.set("digest", digest);
    const uploaded = await request(
      url,
      "PUT",
      bytes,
      "application/octet-stream",
    );
    if (
      uploaded.status !== 201 ||
      uploaded.headers.get("docker-content-digest") !== digest
    )
      throw invalid();
  }
  const target = new URL("manifests/" + output.image, base);
  // Uploading layers can outlast the grant. Check again at the operation
  // that makes a complete image available, even if every blob was cached.
  await authorizeManifest();
  const published = await request(
    target,
    "PUT",
    output.manifest,
    "application/vnd.oci.image.manifest.v1+json",
  );
  if (
    published.status !== 201 ||
    published.headers.get("docker-content-digest") !== output.image
  )
    throw invalid();
  const read = await request(target, "GET");
  await verifiedContent(read, output.image, output.manifest.length);
}

async function verifiedContent(
  read: Response,
  digest: string,
  maximum: number,
) {
  if (read.status !== 200 || !read.body) throw invalid();
  const parts: Buffer[] = [];
  let size = 0;
  const reader = read.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) throw invalid();
      parts.push(Buffer.from(value));
    }
    const data = Buffer.concat(parts);
    if (sha256(data) !== digest) throw invalid();
    return data;
  } finally {
    await reader.cancel();
  }
}

export async function pullManifest(
  request: RegistryRequest,
  partition: string,
  image: string,
  limit: number,
) {
  if (!/^[0-9a-f]{64}$/.test(partition) || !/^sha256:[0-9a-f]{64}$/.test(image))
    throw invalid();
  const base = new URL(
    "/v2/nmt-solutions/service-" + partition + "/",
    registry,
  );
  const manifest = await verifiedContent(
    await request(new URL("manifests/" + image, base), "GET"),
    image,
    Math.min(limit, 4 * 1024 * 1024),
  );
  const { config, layers } = Schema.decodeUnknownSync(manifestSchema)(
    JSON.parse(manifest.toString()),
  );
  const blobs = new Map<string, Buffer>();
  let remaining = limit - manifest.length;
  for (const descriptor of [config, ...layers]) {
    const existing = blobs.get(descriptor.digest);
    if (existing) {
      if (existing.length !== descriptor.size) throw invalid();
      continue;
    }
    if (descriptor.size > remaining) throw invalid();
    const bytes = await verifiedContent(
      await request(new URL("blobs/" + descriptor.digest, base), "GET"),
      descriptor.digest,
      descriptor.size,
    );
    if (bytes.length !== descriptor.size) throw invalid();
    remaining -= bytes.length;
    blobs.set(descriptor.digest, bytes);
  }
  return { image, manifest, blobs };
}
