import * as Schema from "effect/Schema";
import type { ServiceSource } from "@repo/database/schema";

type Repository = Pick<ServiceSource, "repository" | "repoId" | "commit"> & {
  installationId: number;
};
const unavailable = () => new Error("Source unavailable");
const token = Schema.decodeUnknownSync(
  Schema.Struct({
    token: Schema.NonEmptyString,
    permissions: Schema.Record(Schema.String, Schema.Literal("read")),
    repositories: Schema.Tuple([
      Schema.Struct({ id: Schema.Int, full_name: Schema.String }),
    ]),
  }),
);

// Mint a fresh contents-only token. The authenticated request targets a
// management-resolved commit. A download redirect gets no provider headers.
export async function fetchCommit(
  source: Repository,
  appJwt: string,
  request: typeof fetch,
  signal: AbortSignal,
) {
  try {
    const { installationId, repoId, repository, commit } = source;
    if (
      !Number.isSafeInteger(installationId) ||
      installationId <= 0 ||
      !Number.isSafeInteger(repoId) ||
      repoId <= 0 ||
      !/^[\w-]+\/[\w.-]+$/.test(repository) ||
      repository.split("/").some((part) => part === ".." || part === ".") ||
      !/^[a-f0-9]{40}$/.test(commit)
    )
      throw unavailable();
    const options = { redirect: "manual", cache: "no-store", signal } as const;
    const grant = await request(
      "https://api.github.com/app/installations/" +
        installationId +
        "/access_tokens",
      {
        ...options,
        method: "POST",
        headers: {
          Authorization: "Bearer " + appJwt,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          repository_ids: [repoId],
          permissions: { contents: "read" },
        }),
      },
    );
    if (grant.status !== 201) {
      await grant.body?.cancel();
      throw unavailable();
    }
    const authority = token(await grant.json());
    const [authorized] = authority.repositories;
    if (
      authorized.id !== repoId ||
      authorized.full_name !== repository ||
      authority.permissions.contents !== "read" ||
      Object.keys(authority.permissions).some(
        (permission) => !["metadata", "contents"].includes(permission),
      )
    )
      throw unavailable();
    const response = await request(
      "https://api.github.com/repos/" + repository + "/tarball/" + commit,
      {
        ...options,
        headers: { Authorization: "Bearer " + authority.token },
      },
    );
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (response.status !== 302 || !location) throw unavailable();
    const url = new URL(location);
    if (
      url.origin !== "https://codeload.github.com" ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== "/" + repository + "/legacy.tar.gz/" + commit
    )
      throw unavailable();
    const download = await request(url, options);
    if (download.status !== 200 || !download.body) {
      await download.body?.cancel();
      throw unavailable();
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = download.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 64 * 1024 * 1024) throw unavailable();
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      try {
        await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
  } catch {
    throw unavailable();
  }
}
