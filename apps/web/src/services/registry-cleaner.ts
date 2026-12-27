import "server-only";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

type Target = { partition: string; image: string };
export type CleanupResult = "removed" | "uncertain" | "failed";
const packageInfo = Schema.Struct({
  name: Schema.String,
  visibility: Schema.Literal("private"),
  owner: Schema.Struct({ login: Schema.Literal("nmt-solutions") }),
  package_type: Schema.Literal("container"),
});
const version = Schema.Struct({
  id: Schema.Int.check(Schema.isGreaterThan(0)),
  url: Schema.String,
  name: Schema.String,
  metadata: Schema.Struct({
    package_type: Schema.Literal("container"),
    container: Schema.Struct({ tags: Schema.Array(Schema.String) }),
  }),
});
const page = Schema.Array(version).check(Schema.isMaxLength(100));
const unconfirmed = () => new Error("Registry status unavailable");

// The Packages API uses a numeric version ID. Never remove a package, a tag,
// an arbitrary registry URL or a blob shared with another manifest.
export function githubPackages(token: string, request: typeof fetch = fetch) {
  async function repository(target: Target, signal: AbortSignal) {
    if (
      !token ||
      !/^[a-f0-9]{64}$/.test(target.partition) ||
      !/^sha256:[a-f0-9]{64}$/.test(target.image)
    )
      throw unconfirmed();
    const name = "service-" + target.partition;
    const base =
      "https://api.github.com/orgs/nmt-solutions/packages/container/" + name;
    async function send(path: string, method = "GET") {
      return request(base + path, {
        method,
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
        },
        cache: "no-store",
        redirect: "error",
        signal,
      });
    }
    async function read(path: string) {
      const response = await send(path);
      if (response.status !== 200) {
        await response.body?.cancel();
        throw unconfirmed();
      }
      return response.json();
    }
    const info = Schema.decodeUnknownSync(packageInfo)(await read(""));
    if (info.name !== name) throw unconfirmed();
    async function find(state: "active" | "deleted", id?: number) {
      let match: number | undefined;
      for (let number = 1; number <= 100; number++) {
        const entries = Schema.decodeUnknownSync(page)(
          await read(`/versions?state=${state}&per_page=100&page=${number}`),
        );
        for (const entry of entries) {
          if (
            entry.name !== target.image ||
            (id !== undefined && entry.id !== id)
          )
            continue;
          if (
            match ||
            entry.url !== base + "/versions/" + entry.id ||
            entry.metadata.container.tags.length
          )
            throw unconfirmed();
          match = entry.id;
        }
        if (entries.length < 100) return match;
      }
      throw unconfirmed();
    }
    return { base, send, read, find };
  }

  return {
    async locate(target: Target, signal: AbortSignal) {
      const api = await repository(target, signal);
      const id = await api.find("active");
      if (!id) throw unconfirmed();
      return id;
    },
    async remove(
      target: Target,
      id: number,
      signal: AbortSignal,
      checkOnly = false,
    ): Promise<CleanupResult> {
      try {
        const api = await repository(target, signal);
        const active = await api.find("active");
        if (active !== undefined) {
          if (active !== id) return "uncertain";
          const path = "/versions/" + id;
          const current = Schema.decodeUnknownSync(version)(
            await api.read(path),
          );
          if (
            current.id !== id ||
            current.url !== api.base + path ||
            current.name !== target.image ||
            current.metadata.container.tags.length
          )
            return "uncertain";
          if (checkOnly) return "failed";
          const response = await api
            .send(path, "DELETE")
            .catch(() => undefined);
          await response?.body?.cancel();
          if ((await api.find("active")) !== undefined) {
            return response?.status === 403 ? "failed" : "uncertain";
          }
        }
        // A missing or inaccessible package is never proof of deletion.
        if ((await api.find("deleted", id)) === id) return "removed";
      } catch {
        // Preserve the committed identity across timeouts and ambiguous replies.
      }
      return "uncertain";
    },
  };
}

export class RegistryCleaner extends Context.Service<
  RegistryCleaner,
  ReturnType<typeof githubPackages>
>()("web/RegistryCleaner") {
  static readonly layer = Layer.sync(RegistryCleaner, () =>
    githubPackages(process.env.REGISTRY_CLEANUP_TOKEN ?? ""),
  );
}
