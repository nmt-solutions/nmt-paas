import { App } from "octokit";

// This runs inside the staged Vercel build. The release runner never needs
// the App private key, and the build never changes GitHub registration.
export async function checkGitHubApp(env, callback, request = fetch) {
  let token;
  try {
    const app = new App({
      appId: env.GITHUB_APP_ID,
      privateKey: env.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n"),
    });
    const credentials = await app.octokit.auth({ type: "app" });
    token = credentials.token;
  } catch {
    throw Error("Check the GitHub App ID and private key in Vercel.");
  }

  async function read(path) {
    try {
      const response = await request("https://api.github.com" + path, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "User-Agent": "nmt-production-release",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return await response.json();
    } catch {
      // Provider errors can include authentication headers and response bodies.
    }
    throw Error("Could not read GitHub App settings at " + path);
  }

  const app = await read("/app");
  if (
    app?.id !== Number(env.GITHUB_APP_ID) ||
    app.slug !== env.GITHUB_APP_SLUG ||
    app.client_id !== env.GITHUB_APP_CLIENT_ID ||
    !["read", "write"].includes(app.permissions?.contents) ||
    !Array.isArray(app.events) ||
    !app.events.includes("push")
  ) {
    throw Error(
      "Check GitHub App identity, repository access and Push subscription.",
    );
  }

  const hook = await read("/app/hook/config");
  const expected = new URL("/api/github/push", callback);
  // GitHub masks the value. Only a signed delivery can prove both copies match.
  if (
    hook?.url !== expected.href ||
    hook.content_type !== "json" ||
    !["0", 0].includes(hook.insecure_ssl) ||
    typeof hook.secret !== "string" ||
    hook.secret.length === 0 ||
    hook.active === false
  ) {
    throw Error(
      "Check the GitHub webhook URL, JSON format, TLS and signing secret.",
    );
  }
}
