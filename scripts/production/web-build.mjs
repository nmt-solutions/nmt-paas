import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkConnections } from "./connections.mjs";
import { checkGitHubApp } from "./github-app.mjs";

const config = JSON.parse(readFileSync("release.json", "utf8"));
const env = process.env;
if (
  env.VERCEL_ENV !== "production" ||
  env.VERCEL_PROJECT_ID !== config.projectId ||
  env.BASE_DOMAIN !== config.zone ||
  env.NEXT_PUBLIC_WORKOS_REDIRECT_URI !== config.callback
)
  throw Error("Unexpected production deployment target.");

function npm(...args) {
  execFileSync("npm", args, { cwd: "../..", stdio: "inherit" });
}
npm(
  "run",
  "build",
  "--workspace",
  "@nmt/jobs",
  "--workspace",
  "@repo/database",
  "--workspace",
  "@repo/api-sdk",
  "--workspace",
  "@repo/redis",
  "--workspace",
  "@repo/queues",
);
npm("run", "check:production", "--workspace", "web");
// The source broker runs on the Linux host. A console rollout can queue work
// before that host is installed.
if (config.target === "platform") {
  const { checkSourceBroker } = await import("@repo/api-sdk/node-preflight");
  try {
    if (!(await checkSourceBroker(AbortSignal.timeout(7000)))) throw Error();
  } catch {
    throw Error(
      "The private source broker is unavailable or waiting for activation.",
    );
  }
} else if (config.target !== "console") {
  throw Error("Unknown production release target.");
}
await checkGitHubApp(env, config.callback);
try {
  await checkConnections(config.database, env);
} catch {
  throw Error("Production database identity or authority unavailable.");
}
npm("run", "build", "--workspace", "web");

async function callbacks(add = false) {
  const response = await fetch(
    "https://api.workos.com/user_management/redirect_uris" +
      (add ? "" : "?limit=100"),
    {
      method: add ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + env.WORKOS_API_KEY,
        "Content-Type": "application/json",
      },
      body: add ? JSON.stringify({ uri: config.callback }) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    },
  );
  if (!response.ok)
    throw Error("Could not verify WorkOS callback registration.");
  return response.json();
}
const before = await callbacks();
const original = before.data.find((entry) => entry.default);
if (!original || before.list_metadata?.after)
  throw Error("Verify the WorkOS callback inventory.");
if (!before.data.some((entry) => entry.uri === config.callback)) {
  await callbacks(true);
  const after = await callbacks();
  if (
    !after.data.some((entry) => entry.uri === config.callback) ||
    after.data.find((entry) => entry.default)?.id !== original.id
  )
    throw Error("Unexpected WorkOS callback registration.");
}
