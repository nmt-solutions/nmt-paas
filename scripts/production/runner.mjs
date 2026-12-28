import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { requireApproval, verifyCheckout } from "./approval.mjs";
import { release } from "./release.mjs";
import { releaseStep, startReleaseReport } from "./step.mjs";

const localHost = "127.0.0.1";
const localPort = 22222;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

export function connectionProfile(raw, directory, tools) {
  let profile;
  try {
    profile = JSON.parse(raw);
  } catch {
    throw Error("Check the protected release connection.");
  }
  const { hostname, username, hostKey, uuid, runtimeDigest, database } =
    profile ?? {};
  if (
    hostname !== "release-ssh.nmtsolutions.in" ||
    username !== "nmt-release" ||
    !matches(hostKey, /^[a-zA-Z0-9+/]{43}$/) ||
    !matches(runtimeDigest, /^[a-f0-9]{64}$/) ||
    !matches(uuid, uuidPattern) ||
    !matches(database?.name, /^[A-Za-z0-9_-]{1,63}$/) ||
    !matches(
      database?.cluster,
      /^(?:[A-Za-z0-9_.-]{1,63}|neon-[0-9a-f]{32}-[0-9a-f]{32})$/,
    ) ||
    (database.epoch !== undefined && !matches(database.epoch, uuidPattern))
  )
    throw Error("Check the tunnel, machine, runtime and database pins.");
  return {
    hostname,
    target: {
      host: localHost,
      port: localPort,
      username,
      hostKey,
      uuid,
      runtimeDigest,
      privateKeyFile: join(directory, "release-key"),
      database: {
        name: database.name,
        cluster: database.cluster,
        epoch: database.epoch,
        urlFile: join(directory, "migration-url"),
      },
      vercelCli: join(tools, "nmt-cli/node_modules/vercel/dist/vc.js"),
    },
  };
}

async function waitForListener(client) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (client.exitCode !== null || client.signalCode) break;
    const socket = createConnection(localPort, localHost);
    try {
      await once(socket, "connect", { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await delay(250);
    } finally {
      socket.destroy();
    }
  }
  throw Error("Cloudflare Access did not start its private listener.");
}

async function main() {
  startReleaseReport(process.env.GITHUB_STEP_SUMMARY);
  await releaseStep(
    "Recheck approval before opening the private connection",
    () => requireApproval(),
  );
  await releaseStep(
    "Verify the runner checkout before connecting",
    verifyCheckout,
  );
  const env = process.env;
  const keys = [
    "NMT_RELEASE_CONNECTION",
    "NMT_RELEASE_SSH_KEY",
    "NMT_MIGRATION_URL",
    "TUNNEL_SERVICE_TOKEN_ID",
    "TUNNEL_SERVICE_TOKEN_SECRET",
    "VERCEL_TOKEN",
  ];
  await releaseStep("Check the protected release credentials", () => {
    const missing = keys.filter((key) => !env[key]);
    if (missing.length)
      throw Error(
        "Missing protected release credentials " + missing.join(", "),
      );
  });
  const directory = mkdtempSync(join(env.RUNNER_TEMP, "nmt-release-"));
  let client;
  try {
    const { hostname, target } = await releaseStep(
      "Validate the production connection profile",
      () =>
        connectionProfile(
          env.NMT_RELEASE_CONNECTION,
          directory,
          env.RUNNER_TEMP,
        ),
    );
    writeFileSync(
      target.privateKeyFile,
      env.NMT_RELEASE_SSH_KEY.trim() + "\n",
      { mode: 0o600, flag: "wx" },
    );
    writeFileSync(target.database.urlFile, env.NMT_MIGRATION_URL.trim(), {
      mode: 0o600,
      flag: "wx",
    });
    client = spawn(
      join(env.RUNNER_TEMP, "cloudflared"),
      [
        "access",
        "tcp",
        "--hostname",
        hostname,
        "--url",
        localHost + ":" + localPort,
      ],
      {
        stdio: "ignore",
        env: {
          HOME: directory,
          TUNNEL_SERVICE_TOKEN_ID: env.TUNNEL_SERVICE_TOKEN_ID,
          TUNNEL_SERVICE_TOKEN_SECRET: env.TUNNEL_SERVICE_TOKEN_SECRET,
        },
      },
    );
    await releaseStep("Start the Cloudflare Access client", async () => {
      try {
        await once(client, "spawn");
      } catch {
        throw Error("Could not launch the Cloudflare Access client.");
      }
    });
    // The SSH library authenticates the pinned server key before uploading.
    for (const key of keys) {
      if (key !== "VERCEL_TOKEN") delete env[key];
    }
    await releaseStep("Confirm the private SSH listener is available", () =>
      waitForListener(client),
    );
    await release([], target);
  } finally {
    if (client?.pid && client.exitCode === null) client.kill();
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
