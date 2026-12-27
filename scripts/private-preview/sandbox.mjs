import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rm, rename, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";

const root = join(homedir(), ".local/share/nmt-preview");
export const state = join(root, "private");

const unpack = "tar --no-same-owner --no-same-permissions -xf /input.tar";
const build = [
  unpack,
  "if test -f package-lock.json; then npm ci --offline --ignore-scripts --no-audit --no-fund >&2; fi",
  "npm run build >&2",
  "tar -cf - .",
].join("\n");

function sandbox(input, gateway) {
  const runtime = Boolean(gateway);
  const unit = "nmt-private-" + randomUUID();
  const args = [
    "--user",
    "--wait",
    "--collect",
    "--quiet",
    "--pipe",
    "--unit",
    unit,
    "-p",
    // A restart should stop the old child. Only the new controller can
    // restore it with a fresh socket and the currently active artifact.
    "StopPropagatedFrom=nmt-preview-apps.service",
    "-p",
    "After=nmt-preview-apps.service",
    "-p",
    "NoNewPrivileges=true",
    "-p",
    "KillMode=control-group",
    "-p",
    "TasksMax=96",
    "-p",
    "LimitNOFILE=512",
    "-p",
    "LimitCORE=0",
    "-p",
    "CPUQuota=100%",
    "-p",
    "MemorySwapMax=0",
    "-p",
    runtime ? "MemoryMax=768M" : "MemoryMax=1536M",
    "-p",
    "TimeoutStopSec=4s",
    ...(runtime ? [] : ["-p", "RuntimeMaxSec=120s"]),
    "--",
    "/usr/bin/bwrap",
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--clearenv",
    "--ro-bind",
    "/usr",
    "/usr",
    "--symlink",
    "usr/bin",
    "/bin",
    "--symlink",
    "usr/lib",
    "/lib",
    "--symlink",
    "usr/lib64",
    "/lib64",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--ro-bind",
    join(root, "libexec/node"),
    "/tools/node",
    "--ro-bind",
    join(state, "npm"),
    "/opt/npm",
    "--symlink",
    "/opt/npm/bin/npm-cli.js",
    "/tools/npm",
    "--ro-bind",
    input,
    "/input.tar",
    "--size",
    "67108864",
    "--tmpfs",
    "/tmp",
    "--size",
    "402653184",
    "--tmpfs",
    "/work",
    "--setenv",
    "HOME",
    "/tmp",
    "--setenv",
    "PATH",
    "/tools:/usr/bin",
    "--setenv",
    "PORT",
    "3000",
    "--setenv",
    "HOSTNAME",
    "0.0.0.0",
    "--chdir",
    "/work",
  ];
  if (runtime) {
    args.push(
      "--ro-bind",
      gateway,
      "/ingress.sock",
      "--ro-bind",
      join(import.meta.dirname, "bridge.mjs"),
      "/bridge.mjs",
      "--setenv",
      "NODE_ENV",
      "production",
    );
  } else {
    args.push(
      "--ro-bind",
      join(state, "cache"),
      "/cache",
      "--setenv",
      "npm_config_cache",
      "/cache",
    );
  }
  args.push(
    "--",
    "/bin/sh",
    "-eu",
    "-c",
    runtime ? unpack + "\nexec node /bridge.mjs" : build,
  );
  // Build output is a bounded opaque archive. Never extract it on the host.
  const child = spawn("/usr/bin/systemd-run", args, {
    stdio: ["ignore", runtime ? "ignore" : "pipe", "ignore"],
  });
  const finished = once(child, "exit").then(
    ([code]) => code,
    () => -1,
  );
  async function stop() {
    if (child.exitCode !== null) return;
    const stopper = spawn("/usr/bin/systemctl", ["--user", "stop", unit], {
      stdio: "ignore",
    });
    await once(stopper, "exit");
  }
  return { child, finished, stop };
}

async function checksum(file) {
  const hasher = createHash("sha256");
  for await (const data of createReadStream(file)) hasher.update(data);
  return hasher.digest("hex");
}

export async function compile(digest) {
  const source = join(state, "sources", digest + ".tar");
  if (
    (await stat(source)).size > 32 * 1024 ** 2 ||
    (await checksum(source)) !== digest
  )
    throw Error("Source changed");
  const temporary = join(state, "artifacts", randomUUID() + ".part");
  const job = sandbox(source);
  try {
    let bytes = 0;
    await pipeline(
      job.child.stdout,
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > 192 * 1024 ** 2) throw Error("Artifact too large");
          yield chunk;
        }
      },
      createWriteStream(temporary, { flags: "wx", mode: 0o400 }),
    );
    if ((await job.finished) !== 0 || !bytes) throw Error("Build failed");
    const artifact = await checksum(temporary);
    await rename(temporary, join(state, "artifacts", artifact + ".tar"));
    return artifact;
  } finally {
    await job.stop();
    await rm(temporary, { force: true });
  }
}

export async function launch(artifact, gateway) {
  const file = join(state, "artifacts", artifact + ".tar");
  if ((await checksum(file)) !== artifact) throw Error("Artifact changed");
  return sandbox(file, gateway);
}
