import { Buffer } from "node:buffer";
import process from "node:process";

let currentHead = "a".repeat(40);
const pending = new Map();
process.on("message", ({ commit, hold, resume }) => {
  if (resume) {
    pending.get(resume)?.();
    pending.delete(resume);
    process.send("resumed");
    return;
  }
  if (!commit) return;
  currentHead = commit;
  if (hold) pending.set(commit, null);
  process.send("updated");
});

const owner = { id: 99, login: "studio" };
const repository = {
  id: 4567,
  name: "storefront",
  owner,
  default_branch: "main",
  private: true,
  updated_at: "2026-11-01T00:00:00Z",
  html_url: "https://example.invalid/studio/storefront",
};

const tools = {
  ...repository,
  id: 4568,
  name: "tools",
  default_branch: "stable",
  html_url: "https://example.invalid/studio/tools",
};

export function github(url, headers) {
  function json(body, status = 200) {
    const response = Response.json(body, { status });
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  }

  const path = decodeURIComponent(url.pathname);
  const sha = path.split("/").at(-1);
  if (
    path.startsWith("/repos/studio/storefront/commits/") &&
    pending.has(sha)
  ) {
    return new Promise((resolve) => {
      pending.set(sha, () => resolve(json({ sha })));
      process.send("checking");
    });
  }
  switch (path) {
    case "/login/oauth/access_token":
      return json({
        access_token: "ghu_fixture",
        token_type: "bearer",
        scope: "",
      });
    case "/user/installations":
      return json({
        total_count: 1,
        installations: [{ id: 456, app_id: 1, suspended_at: null }],
      });
    case "/apps/console":
      return json({ id: 1, name: "Console", slug: "console" });
    case "/app/installations/456":
    case "/app/installations/457":
      return json({
        id: Number(url.pathname.split("/").at(-1)),
        app_id: 1,
        account: owner,
        suspended_by: null,
      });
    case "/app/installations/456/access_tokens":
    case "/app/installations/457/access_tokens":
      return json(
        {
          token: "ghs_fixture_" + url.pathname.split("/").at(-2),
          expires_at: "2099-01-01T00:00:00Z",
        },
        201,
      );
    case "/installation/repositories":
      if (headers.get("authorization")?.endsWith("ghs_fixture_457")) {
        return json({ repositories: [repository, tools], total_count: 2 });
      }
      return json({ repositories: [repository], total_count: 1 });
    case "/repositories/4567":
    case "/repos/studio/storefront":
      return json(repository);
    case "/repos/studio/storefront/contents":
      return json([{ name: "package.json" }]);
    case "/repos/studio/storefront/contents/package.json":
      return json({
        content: Buffer.from('{"dependencies":{"vite":"1"}}').toString(
          "base64",
        ),
      });
    case "/repos/studio/storefront/commits/main":
    case "/repos/studio/storefront/commits/" + "a".repeat(40):
      return json({ sha: "a".repeat(40) });
    case "/repos/studio/storefront/branches/main":
      return json({ name: "main", commit: { sha: currentHead } });
    case "/repos/studio/storefront/commits/" + currentHead:
      return json({ sha: currentHead });
    case "/repos/studio/storefront/branches/release/api":
      return json({ name: "release/api", commit: { sha: "b".repeat(40) } });
    case "/repos/studio/storefront/commits/" + "b".repeat(40):
      return json({ sha: "b".repeat(40) });
    case "/repos/studio/tools/branches/stable":
      return json({ name: "stable", commit: { sha: "c".repeat(40) } });
    case "/repos/studio/tools/commits/" + "c".repeat(40):
      return json({ sha: "c".repeat(40) });
    default:
      return json({ message: "Unknown GitHub fixture request" }, 404);
  }
}
