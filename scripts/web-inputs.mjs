import { execFileSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  lstatSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
export function copyWeb(destination, migrationBytes) {
  // Export only the web workspace and its build inputs. Never copy a private
  // working directory, a saved Vercel login, or an environment file.
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "apps/web",
      "packages",
      "docs/config/platform-defaults.v1.json",
      // The web type check also imports the API, worker and console fixtures.
      "apps/api",
      "apps/worker",
      "tests",
      "package.json",
      "package-lock.json",
      "turbo.json",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  const files = new Set([
    ...paths,
    "packages/database/src/access-layer/cluster-identity.ts",
    "apps/web/src/config/private-host.json",
    "apps/worker/src/deployment/builder.json",
    "apps/worker/src/workers/consume-deployments.ts",
    "apps/web/src/app/api/private-apps/route.ts",
    "apps/web/src/app/dashboard/layout.tsx",
    "apps/web/src/app/dashboard/private-apps.tsx",
    "apps/web/src/services/private-host.ts",
    "apps/web/src/config/deployment-mode.ts",
    "apps/web/src/config/production-sites.ts",
    "apps/web/src/config/billing-policy.ts",
    "apps/web/scripts/check-production.ts",
    "apps/web/src/services/production-readiness.ts",
    "apps/web/src/services/release-policy.ts",
    "apps/web/src/services/login-request.ts",
    "apps/web/src/services/preview-events.ts",
    "apps/web/src/services/preview-releases.ts",
    "apps/web/tests/private-apps.test.mjs",
  ]);
  // Local release tests can run before git add. Include only the SQL from
  // new migration directories, subject to the same digest check as tracked SQL.
  const directory = "packages/database/database/development";
  for (const entry of readdirSync(join(root, directory), {
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) {
      files.add(`${directory}/${entry.name}/migration.sql`);
    }
  }
  for (const path of files) {
    if (path.endsWith(".tsbuildinfo") || path.startsWith("packages/docker/"))
      continue;
    const source = join(root, path);
    if (
      !lstatSync(source).isFile() ||
      /(^|\/)\.env|(\.pem|\.key|\.log|\.npmrc)$/i.test(path)
    )
      throw Error("Unexpected build input " + path);
    const target = join(destination, path);
    mkdirSync(dirname(target), { recursive: true });
    const migration =
      /^packages\/database\/database\/development\/([^/]+)\/migration\.sql$/.exec(
        path,
      );
    if (migration) {
      writeFileSync(target, migrationBytes(source, migration[1]));
    } else if (/\.(ts|tsx)$/.test(path))
      writeFileSync(
        target,
        readFileSync(source, "utf8").replaceAll("\r\n", "\n"),
      );
    else copyFileSync(source, target);
  }

  execFileSync(
    "git",
    [
      "apply",
      "--whitespace=error",
      join(root, "scripts/production/vercel.patch"),
    ],
    { cwd: destination },
  );
}
