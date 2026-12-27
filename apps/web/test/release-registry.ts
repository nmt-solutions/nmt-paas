import { createHash } from "node:crypto";
import type { RegistryRequest } from "../src/services/publication/registry";

export function localRegistry() {
  const blobs = new Map<string, Buffer>();
  const manifests = new Map<string, Buffer>();
  const store = {
    blobs,
    manifests,
    wrongContent: false,
    foreignUpload: false,
    request: (async (url, method, bytes): Promise<Response> => {
      const digest = url.pathname.split("/").at(-1)!;
      if (method === "HEAD")
        return new Response(null, {
          status: blobs.has(digest) ? 200 : 404,
          headers: { "docker-content-digest": digest },
        });
      if (method === "POST") {
        const location = store.foreignUpload
          ? "https://foreign.invalid/upload"
          : url.pathname + "id";
        return new Response(null, { status: 202, headers: { location } });
      }
      if (method === "PUT" && bytes) {
        const actual =
          "sha256:" + createHash("sha256").update(bytes).digest("hex");
        if (url.pathname.includes("/manifests/")) manifests.set(actual, bytes);
        else if (url.searchParams.get("digest") === actual)
          blobs.set(actual, bytes);
        return new Response(null, {
          status: 201,
          headers: { "docker-content-digest": actual },
        });
      }
      const value = manifests.get(digest);
      return new Response(
        store.wrongContent || !value ? "incorrect" : new Uint8Array(value),
      );
    }) satisfies RegistryRequest,
  };
  return store;
}
