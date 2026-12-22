import { Buffer } from "node:buffer";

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

export function github(url) {
  function json(body, status = 200) {
    const response = Response.json(body, { status });
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  }

  switch (url.pathname) {
    case "/apps/console":
      return json({ id: 1, name: "Console", slug: "console" });
    case "/app/installations/456":
      return json({ id: 456, account: owner, suspended_by: null });
    case "/app/installations/456/access_tokens":
      return json(
        { token: "ghs_fixture", expires_at: "2099-01-01T00:00:00Z" },
        201,
      );
    case "/installation/repositories":
      return json({ repositories: [repository], total_count: 1 });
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
      return json({ sha: "a".repeat(40) });
    default:
      return json({ message: "Unknown GitHub fixture request" }, 404);
  }
}
