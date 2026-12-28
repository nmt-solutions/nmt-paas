import { Client } from "ssh2";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { releaseStep } from "./step.mjs";

export const runtimeFiles = [
  "runtime-versions",
  "containerd.toml",
  "configuration.toml",
  "containerd",
  "containerd-shim-kata-v2",
  "qemu-system-x86_64",
  "vmlinux.container",
  "kata-containers.img",
  "buildkitd",
  "node",
  "postgres",
  "ctr",
  "execution-containerd.toml",
  "executions.json",
  "preflight.json",
  "nmt-provisioner",
  "nmt-canary",
  "nmt-workload-tunnel.service",
];

const installer = readFileSync(new URL("host.py", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function runtimePins(target) {
  const manifest = readFileSync(join(target.runtime, "manifest.json"));
  if (digest(manifest) !== target.runtimeDigest)
    throw Error("Unreviewed runtime manifest.");
  const pins = JSON.parse(manifest);
  if (
    Object.keys(pins).length !== runtimeFiles.length ||
    runtimeFiles.some((name) => !/^[0-9a-f]{64}$/.test(pins[name]))
  )
    throw Error("Incomplete runtime manifest.");
  return pins;
}

export async function artifacts(folder, target, mode) {
  const pins = mode === "release" && target.runtime ? runtimePins(target) : {};
  const hostRuntime =
    mode === "release" && !target.runtime ? target.runtimeDigest : undefined;
  const files = {};
  const paths = {};
  const compiled = [
    "node-manager",
    "nmt-build",
    "nmt-check",
    "node-manager.test",
    "nmt-build.test",
    "worker.cjs",
  ];
  // Rehearsal produces a candidate. Activation always uses the independently
  // pinned executable from the reviewed runtime.
  if (mode === "prepare") compiled.push("nmt-provisioner");
  for (const name of [...compiled, ...Object.keys(pins)]) {
    const file = join(pins[name] ? target.runtime : folder, name);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    files[name] = hash.digest("hex");
    if (pins[name] && files[name] !== pins[name])
      throw Error("Runtime artifact mismatch " + name);
    paths[name] = file;
  }
  const version = digest(
    JSON.stringify([digest(installer), files, target.uuid, hostRuntime]),
  ).slice(0, 32);
  return { files, paths, version, hostRuntime };
}

export async function installAndDeploy(deploy, expect, send) {
  await releaseStep(
    "Verify the host runtime against the approved manifest",
    () => expect("REVIEWED"),
  );
  await releaseStep(
    "Verify the Cloudflare workload tunnel on Linux",
    async () => {
      send("CHECK_TUNNEL");
      await expect("READY");
    },
  );
  await deploy.migrate();
  await releaseStep("Stage the Linux release", async () => {
    send("INSTALL");
    await expect("STAGED");
  });
  await deploy.rollout(async () => {
    await releaseStep("Request Linux service activation", () =>
      send("ACTIVATE"),
    );
    await releaseStep("Confirm Linux service health", () => expect("HEALTHY"));
  });
  await releaseStep("Commit the Linux release", async () => {
    send("COMMIT");
    await expect("COMMITTED");
  });
}

function exec(client, command) {
  return promisify(client.exec.bind(client))(command);
}

async function command(client, cmd) {
  const channel = await exec(client, cmd);
  const done = once(channel, "close");
  channel.resume();
  channel.stderr.resume();
  channel.end();
  if ((await done)[0] !== 0)
    throw Error("Remote staging or native checks failed.");
}

export async function withHost(target, bundle, mode, deploy) {
  const password = target.passwordFile
    ? readFileSync(target.passwordFile, "utf8").trimEnd()
    : null;
  const client = new Client();
  const source = "/tmp/nmt-release-" + randomUUID();
  const { files, paths, version } = bundle;
  const request = {
    uuid: target.uuid,
    mode,
    version,
    files,
    source,
    hostRuntime: bundle.hostRuntime,
  };
  let created = false;
  try {
    const ready = once(client, "ready");
    client.on("error", () => client.end());
    client.connect({
      host: target.host,
      port: target.port ?? 22,
      username: target.username,
      readyTimeout: 15000,
      keepaliveInterval: 10000,
      algorithms: { serverHostKey: ["ssh-ed25519"] },
      hostVerifier(key) {
        return (
          createHash("sha256")
            .update(key)
            .digest("base64")
            .replace(/=+$/, "") === target.hostKey
        );
      },
      ...(password
        ? { password }
        : { privateKey: readFileSync(target.privateKeyFile) }),
    });
    await releaseStep("Authenticate the pinned Linux SSH host", () => ready);
    await releaseStep("Upload the release artifacts over SFTP", async () => {
      const sftp = await promisify(client.sftp.bind(client))();
      await promisify(sftp.mkdir.bind(sftp))(source, { mode: 0o700 });
      created = true;
      for (const [name, file] of Object.entries(paths)) {
        await promisify(sftp.fastPut.bind(sftp))(file, source + "/" + name, {
          mode: 0o700,
        });
      }
      sftp.end();
    });
    // Only fixed names and SHA-256 strings enter the command. Tests never get
    // the sudo credential or deployment environment.
    const checks = ["node-manager.test", "nmt-build.test"]
      .map((name) => files[name] + "  " + name)
      .join("\n");
    const enter = "cd " + source + " && ";
    const test = enter + "env -i PATH=/usr/bin:/bin HOME=$PWD ./";
    await releaseStep("Verify uploaded test binary checksums", () =>
      command(client, enter + "echo '" + checks + "' | sha256sum -c -"),
    );
    await releaseStep("Test the node manager on the deployment host", () =>
      command(client, test + "node-manager.test"),
    );
    await releaseStep("Test the builder on the deployment host", () =>
      command(client, test + "nmt-build.test"),
    );
    const script = Buffer.concat([
      installer,
      Buffer.from("\nrelease(" + JSON.stringify(request) + ")\n"),
    ]);
    const sudo =
      password || target.sudoFile ? "sudo -S -p NMT_SUDO " : "sudo -n ";
    const installed = "/opt/nmt/tools/host.py";
    const channel = bundle.hostRuntime
      ? await exec(
          client,
          "echo '" +
            digest(installer) +
            "  " +
            installed +
            "' | sha256sum -c - --quiet && " +
            "sudo -n -- /usr/bin/python3 -I -u " +
            installed,
        )
      : await exec(
          client,
          sudo +
            "python3 -I -u -c 'import base64;exec(base64.b64decode(\"" +
            script.toString("base64") +
            "\"))'",
        );
    const closed = once(channel, "close");
    if (bundle.hostRuntime) channel.write(JSON.stringify(request) + "\n");
    let answered = false;
    let stderr = "";
    channel.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-1024);
      if (!answered && stderr.includes("NMT_SUDO")) {
        answered = true;
        const secret = target.sudoFile
          ? readFileSync(target.sudoFile, "utf8").trimEnd()
          : password;
        channel.write(secret + "\n");
      } else if (answered && stderr.includes("Sorry, try again")) {
        channel.end();
      }
    });
    const lines = createInterface({ input: channel, crlfDelay: Infinity });
    const iterator = lines[Symbol.asyncIterator]();
    async function expect(marker) {
      for (;;) {
        const { value, done } = await iterator.next();
        if (done) {
          const reason = stderr.match(/RuntimeError: ([\w /.-]+)/)?.[1];
          throw Error(reason || "Linux release stopped before " + marker + ".");
        }
        if (value === marker) return;
        if (
          /^(INSTALLED |BLOCKED |Ubuntu |Verified private peer over TLS 1\.3$|Local prerequisites)/.test(
            value,
          )
        )
          console.log(value);
      }
    }
    if (mode === "prepare") {
      await expect("PREPARED");
    } else {
      try {
        await installAndDeploy(deploy, expect, (action) =>
          channel.write(action + "\n"),
        );
      } catch (error) {
        channel.end();
        await closed;
        throw error;
      }
    }
    if ((await closed)[0] !== 0)
      throw Error("Verify the final Linux release state.");
  } finally {
    if (created) {
      const paths = Object.keys(files).map((name) => source + "/" + name);
      await command(
        client,
        "rm -f -- " + paths.join(" ") + " && rmdir -- " + source,
      ).catch(() =>
        console.error("Temporary upload cleanup needs attention", source),
      );
    }
    client.end();
  }
}
