import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { artifacts, runtimePins, withHost } from "./host.mjs";
import { packWorker } from "./pack-worker.mjs";
import { requireApproval, verifyCheckout } from "./approval.mjs";
import { reviewMigrations } from "./database.mjs";
import { releaseStep } from "./step.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const profile = join(homedir(), ".config", "nmt-paas", "production.json");

function run(args, options = {}) {
  execFileSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
}

export async function release(args, connection) {
  if (
    args.length > 1 ||
    (args.length && !["--prepare", "--plan"].includes(args[0]))
  )
    throw Error(
      "Use release:production with --plan, --prepare or no arguments.",
    );
  const mode = args[0]?.slice(2) ?? "release";
  if (mode === "release") {
    await releaseStep("Recheck approval before packaging", () =>
      requireApproval(),
    );
    await releaseStep(
      "Verify the source revision before packaging",
      verifyCheckout,
    );
  }
  if (mode !== "prepare") {
    await releaseStep(
      "Validate migration files before packaging",
      reviewMigrations,
    );
    await releaseStep("Enforce production settings before packaging", () =>
      run(
        [
          "--conditions=react-server",
          "--import",
          "tsx",
          "scripts/check-production.ts",
          "--required",
          "--settings-only",
        ],
        { cwd: join(root, "apps/web") },
      ),
    );
    if (mode === "plan") {
      console.log(
        "Production settings and migration files checked. No connections opened.",
      );
      return;
    }
  }
  const target = connection ?? JSON.parse(readFileSync(profile, "utf8"));
  if (
    !target.host ||
    !target.username ||
    !/^[a-zA-Z0-9+/]{43}$/.test(target.hostKey) ||
    !/^[0-9a-f-]{36}$/.test(target.uuid)
  )
    throw Error("Incomplete production host profile.");
  if (mode !== "prepare") {
    if (
      !/^[a-f0-9]{64}$/.test(target.runtimeDigest) ||
      !target.database ||
      !target.vercelCli
    )
      throw Error(
        "Supply the reviewed runtime, database and Vercel references in the production profile.",
      );
    if (target.runtime) runtimePins(target);
  }
  const temp = mkdtempSync(join(tmpdir(), "nmt-production-"));
  try {
    const folder = join(temp, "linux");
    const env = { ...process.env };
    delete env.VERCEL_TOKEN;
    delete env.GH_TOKEN;
    if (target.goBin) env.PATH = target.goBin + delimiter + env.PATH;
    await releaseStep("Compile the approved Linux binaries", () =>
      run(["scripts/production/stage.mjs", folder], { env }),
    );
    await releaseStep("Bundle the recovery worker", () =>
      packWorker(join(folder, "worker.cjs"), target.database),
    );
    const bundle = await releaseStep(
      "Calculate release artifact checksums",
      () => artifacts(folder, target, mode),
    );
    let deploy;
    if (mode === "release") {
      const { prepareWeb } = await import("./web.mjs");
      deploy = await prepareWeb(target, join(temp, "web"));
    }
    await withHost(target, bundle, mode, deploy);
    console.log(
      mode === "prepare"
        ? "Prepared inactive release. No traffic changed."
        : "Production release verified.",
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  release(process.argv.slice(2)).catch((error) => {
    if (!error.status) console.error(error.message);
    process.exitCode = 1;
  });
