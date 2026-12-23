import { parse } from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const copyEnvFiles = () => {
  const rootDir = process.cwd();
  const sourceEnv = path.join(rootDir, ".env");

  if (!fs.existsSync(sourceEnv)) {
    console.error(`Root .env not found: ${sourceEnv}`);
    process.exit(1);
  }

  const values = parse(fs.readFileSync(sourceEnv));
  const redis = ["REDIS_HOST", "REDIS_PORT", "REDIS_PASSWORD"];
  const node = [...redis, "API_APP_PORT", "NODE_VERIFICATION_KEY"];
  const database = [
    "DB_ENV",
    "DEV_DATABASE_URL",
    "PROD_DATABASE_URL",
    "BASE_DOMAIN",
  ];
  const worker = [
    ...database,
    ...redis,
    "GITHUB_APP_ID",
    "GITHUB_APP_SLUG",
    "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_PAT",
    "GITHUB_USER_NAME",
    "ENV_ENCRYPTION_KEY",
  ];

  // Never replicate management credentials or the signing key into a
  // node, worker, Docker project or shared SDK checkout.
  const settings = {
    "apps/api": node,
    "apps/node-manager": node,
    "apps/worker": worker,
    "packages/database": database,
    "packages/redis": redis,
    "packages/queues": redis,
    "apps/web": [
      ...database,
      "API_BASE_URL",
      "NODE_SIGNING_KEY",
      "ENV_ENCRYPTION_KEY",
      "SERVICE_SECRET_KEY",
      "SECRET_AUTHORITY_DATABASE_URL",
      "WORKOS_CLIENT_ID",
      "WORKOS_API_KEY",
      "WORKOS_COOKIE_PASSWORD",
      "NEXT_PUBLIC_WORKOS_REDIRECT_URI",
      "GITHUB_APP_ID",
      "GITHUB_APP_SLUG",
      "GITHUB_APP_CLIENT_ID",
      "GITHUB_APP_CLIENT_SECRET",
      "GITHUB_APP_WEBHOOK_SECRET",
      "GITHUB_APP_PRIVATE_KEY",
    ],
  };
  for (const [workspace, keys] of Object.entries(settings)) {
    const directory = path.join(rootDir, workspace);
    if (!fs.existsSync(directory)) continue;
    const entries = [];
    for (const key of keys) {
      const value = values[key];
      if (value === undefined) continue;
      const quote = ["'", '"', "`"].find(
        (delimiter) => !value.includes(delimiter),
      );
      if (!quote || parse(`${key}=${quote}${value}${quote}`)[key] !== value)
        throw new Error(`Cannot copy ${key} safely`);
      entries.push(`${key}=${quote}${value}${quote}`);
    }
    fs.writeFileSync(path.join(directory, ".env"), entries.join("\n") + "\n", {
      mode: 0o600,
    });
    console.log(`Configured ${workspace}/.env`);
  }

  console.log("Copy Env File Done.");
};

const currentFile = fileURLToPath(import.meta.url);
const executedFile = process.argv[1] ? path.resolve(process.argv[1]) : "";

if (currentFile === executedFile) {
  copyEnvFiles();
}
