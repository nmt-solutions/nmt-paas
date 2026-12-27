import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { copyWeb } from "../web-inputs.mjs";
import { requireApproval, verifyCheckout } from "./approval.mjs";
import { migrate, migrationBytes } from "./database.mjs";
import { releaseStep } from "./step.mjs";

const project = {
  projectId: "prj_IMAGsgCoyf3XhkcMCHBeTDEQSQeW",
  orgId: "team_KcQIKHFr0SKxNkZqEpi2M1Hh",
  projectName: "nmt-paas-web",
};
const origin = "https://deploy.nmtsolutions.in";
const settings = {
  DB_ENV: "production",
  BASE_DOMAIN: "nmtsolutions.in",
  NEXT_PUBLIC_WORKOS_REDIRECT_URI: origin + "/api/auth/callback",
};

export function stageWeb(destination, database, id) {
  if (!/^[0-9a-f]{40}$/.test(id))
    throw Error("Expected an immutable release revision.");
  mkdirSync(destination, { mode: 0o700 });
  copyWeb(destination, migrationBytes);
  // Keep the probe credential in this runner only. Public health checks must
  // not be able to initiate challenges against the manager.
  const probe = randomBytes(32).toString("hex");
  const web = join(destination, "apps/web");
  const json = (file, value) =>
    writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  mkdirSync(join(destination, ".vercel"));
  json(join(destination, ".vercel/project.json"), project);
  json(join(web, "release.json"), {
    id,
    probeDigest: createHash("sha256").update(probe).digest("hex"),
    projectId: project.projectId,
    zone: settings.BASE_DOMAIN,
    callback: settings.NEXT_PUBLIC_WORKOS_REDIRECT_URI,
    database: {
      cluster: database.cluster,
      name: database.name,
      epoch: database.epoch,
    },
  });
  json(join(web, "vercel.json"), {
    git: { deploymentEnabled: { main: false } },
    installCommand: "cd ../.. && npm ci --ignore-scripts --no-audit --no-fund",
    buildCommand: "node web-build.mjs",
  });
  for (const name of ["web-build.mjs", "connections.mjs", "github-app.mjs"]) {
    copyFileSync(new URL(name, import.meta.url), join(web, name));
  }
  const route = join(web, "src/app/api/health");
  mkdirSync(route, { recursive: true });
  copyFileSync(new URL("health.ts", import.meta.url), join(route, "route.ts"));
  return probe;
}

function vercel(cli, cwd) {
  return async (args) => {
    const env = { ...process.env };
    delete env.GH_TOKEN;
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [cli, ...args, "--scope", "nmt-solutions"],
        {
          cwd,
          env,
          timeout: 12 * 60 * 1000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        },
      );
      return stdout.trim();
    } catch {
      throw Error(
        "Vercel " + args[0] + " failed. Check the protected deployment logs.",
      );
    }
  };
}

export async function production(cli, checkConnections = false) {
  const current = JSON.parse(
    await cli(["api", "/v9/projects/" + project.projectId, "--raw"]),
  );
  const live = current.targets?.production;
  if (
    current.id !== project.projectId ||
    current.accountId !== project.orgId ||
    current.rootDirectory !== "apps/web" ||
    current.name !== project.projectName ||
    !/^dpl_[A-Za-z0-9]+$/.test(live?.id) ||
    !live.alias?.includes(new URL(origin).hostname)
  )
    throw Error("Verify the existing production project and console domain.");
  if (checkConnections) {
    const configured = new Set(
      current.env
        ?.filter((item) => item.target?.includes("production"))
        .map((item) => item.key),
    );
    const required = [
      "PROD_DATABASE_URL",
      "CONTROL_AUTHORITY_DATABASE_URL",
      "SECRET_AUTHORITY_DATABASE_URL",
      "WORKOS_API_KEY",
      "WORKOS_CLIENT_ID",
      "WORKOS_COOKIE_PASSWORD",
      "GITHUB_APP_ID",
      "GITHUB_APP_SLUG",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_CLIENT_ID",
      "GITHUB_APP_CLIENT_SECRET",
      "GITHUB_APP_WEBHOOK_SECRET",
      "SERVICE_SECRET_KEY",
      "ENV_ENCRYPTION_KEY",
      "WORKLOAD_NODE_CONNECTIONS",
      "RELEASE_BROKER_SIGNING_KEY",
      "RELEASE_BROKER_CONNECTION",
      "ARTIFACT_ENDPOINT",
      "ARTIFACT_ACCESS_KEY",
      "ARTIFACT_SECRET",
      "RESEND_WEBHOOK_SECRET",
    ];
    const missing = required.filter((key) => !configured.has(key));
    if (missing.length)
      throw Error("Missing production connections " + missing.join(", "));
  }
  return live.id;
}

// A domain can remain attached to a Vercel deployment after its DNS record disappears.
export async function checkConsoleDomain(cli) {
  const hostname = new URL(origin).hostname;
  const route = `/v6/domains/${hostname}/config?projectIdOrName=${project.projectId}`;
  const config = JSON.parse(await cli(["api", route, "--raw"]));
  if (!config?.configuredBy || config.misconfigured !== false) {
    throw Error("Verify DNS for " + hostname + " in Vercel before migrating.");
  }
}

export async function deployWeb(cli) {
  // All secret values remain in the linked project's production environment.
  const args = ["deploy", "--yes", "--prod", "--skip-domain"];
  for (const [key, value] of Object.entries(settings)) {
    args.push("--env", key + "=" + value, "--build-env", key + "=" + value);
  }
  const url = await cli(args);
  if (
    !/^https:\/\/nmt-paas(-web)?-[a-z0-9]+-nmt-solutions\.vercel\.app$/.test(
      url,
    )
  )
    throw Error("Unexpected staged deployment URL.");
  const deployment = JSON.parse(
    await cli(["api", "/v13/deployments/" + new URL(url).hostname, "--raw"]),
  );
  if (
    deployment.projectId !== project.projectId ||
    deployment.url !== new URL(url).hostname ||
    deployment.readyState !== "READY" ||
    deployment.target !== "production" ||
    !/^dpl_[a-zA-Z0-9]+$/.test(deployment.id)
  )
    throw Error("The staged production build is not ready.");
  return deployment.id;
}

async function health(id, probe) {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const response = await fetch(origin + "/api/health", {
        cache: "no-store",
        headers: { "X-NMT-Release-Probe": probe },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        const status = await response.json();
        if (
          status.release === id &&
          status.workloadTunnel === true &&
          status.sourceBroker === true
        )
          return;
      }
    } catch {
      // Allow a brief propagation delay after promotion.
    }
    await delay(2500);
  }
  throw Error(
    "The production console failed its database, revision, workload tunnel or source broker check.",
  );
}

export async function rollout({
  stage,
  activate,
  current,
  previous,
  promote,
  check,
  rollback,
  approve,
}) {
  const candidate = await releaseStep(
    "Build the Vercel deployment without assigning domains",
    stage,
  );
  await releaseStep(
    "Check for a competing deployment during staging",
    async () => {
      if ((await current()) !== previous || candidate === previous)
        throw Error("Production changed during staging.");
    },
  );
  await releaseStep(
    "Recheck approval before activating Linux services",
    approve,
  );
  await activate();
  await releaseStep("Check the live revision before promotion", async () => {
    if ((await current()) !== previous)
      throw Error("Another deployment is live.");
  });
  try {
    await releaseStep("Promote the staged Vercel deployment", () =>
      promote(candidate),
    );
    await releaseStep("Check deploy.nmtsolutions.in/api/health", check);
    await releaseStep(
      "Confirm Vercel serves the promoted revision",
      async () => {
        if ((await current()) !== candidate)
          throw Error("Production promotion was not confirmed.");
      },
    );
  } catch (error) {
    // A timed-out promotion may already have taken effect. Never undo a
    // different release, and never try to reverse a committed migration.
    const live = await releaseStep(
      "Identify the live deployment before rollback",
      current,
    );
    if (live === candidate) {
      await releaseStep("Restore the previous Vercel deployment", () =>
        rollback(previous),
      );
      await releaseStep(
        "Confirm the previous Vercel deployment is live",
        async () => {
          if ((await current()) !== previous)
            throw Error("Verify production rollback immediately.");
        },
      );
    } else if (live !== previous) {
      throw Error(
        "Production changed independently. Verify the live revision.",
      );
    }
    throw error;
  }
}

export async function prepareWeb(target, destination) {
  const id = process.env.GITHUB_SHA;
  const probe = await releaseStep("Prepare the production console source", () =>
    stageWeb(destination, target.database, id),
  );
  const cli = vercel(target.vercelCli, destination);
  const previous = await releaseStep(
    "Verify the production Vercel project configuration",
    () => production(cli, true),
  );
  return {
    async migrate() {
      await releaseStep("Recheck approval before database migration", () =>
        requireApproval(),
      );
      await releaseStep(
        "Verify the checkout before database migration",
        verifyCheckout,
      );
      await releaseStep(
        "Confirm the live revision before database migration",
        async () => {
          if ((await production(cli)) !== previous)
            throw Error("Production changed before migration.");
        },
      );
      await releaseStep("Verify DNS for deploy.nmtsolutions.in", () =>
        checkConsoleDomain(cli),
      );
      await releaseStep("Apply pending PostgreSQL migrations", () =>
        migrate(target.database),
      );
    },
    rollout(activate) {
      return rollout({
        stage: () => deployWeb(cli),
        activate,
        previous,
        current: () => production(cli),
        approve: () => requireApproval(),
        promote: (version) =>
          cli(["promote", version, "--yes", "--timeout=3m"]),
        check: () => health(id, probe),
        rollback: (version) =>
          cli(["rollback", version, "--yes", "--timeout=3m"]),
      });
    },
  };
}
