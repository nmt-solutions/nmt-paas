"""Reproduce the OCI PID-bound failure in one fresh, bounded Kata guest."""

import argparse
import datetime
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import time
import tomllib
import uuid

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
sys.path.insert(0, str(ROOT))
from runtime_helpers import CONFIG, CTR, remove_container

assert (ROOT / "OWNED_BY_NMT_POC").is_file()
assert pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").is_file()
configuration = tomllib.loads((ROOT / "containerd.toml").read_text())
assert configuration["root"] == str(ROOT / "containerd-root")
socket = pathlib.Path("/run/nmt-poc-20261116/containerd.sock")
assert configuration["grpc"]["address"] == str(socket)
assert not socket.exists()
assert (
    subprocess.run(
        ["systemctl", "is-active", "--quiet", "nmt-poc-20261116-containerd.service"],
        check=False,
    ).returncode
    != 0
)

assert (
    subprocess.run(
        ["systemctl", "is-active", "--quiet", "nmt-poc-pid-build-20261117.service"],
        check=False,
    ).returncode
    != 0
), "Do not overlap compiler and guest reservations"
available_memory = next(
    int(line.split()[1]) * 1024
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines()
    if line.startswith("MemAvailable:")
)
assert available_memory >= 5 * 1024**3
assert shutil.disk_usage(ROOT).free >= 10 * 1024**3
for process in pathlib.Path("/proc").iterdir():
    if not process.name.isdigit():
        continue
    try:
        executable = (process / "cmdline").read_bytes().split(b"\0")[0]
        if (process / "stat").read_text().split()[2] == "Z":
            continue
        assert not any(
            name in executable
            for name in [
                b"qemu-system",
                b"virtiofsd",
                b"containerd-shim-kata",
                b"containerd-shim-nmt-pid",
            ]
        ), "Inspect pre-existing VMMs before admitting a test guest"
    except (FileNotFoundError, ProcessLookupError):
        pass

suffix = uuid.uuid4().hex[:8]
parser = argparse.ArgumentParser()
parser.add_argument("--trusted-guest-guard", action="store_true")
parser.add_argument("--candidate-runtime", action="store_true")
parser.add_argument("--mixed-users", action="store_true")
arguments = parser.parse_args()
assert not (arguments.trusted_guest_guard and arguments.mixed_users)
runtime_type = "io.containerd.kata.v2"
runtime_path = str(ROOT / "bin")
if arguments.candidate_runtime:
    candidate = json.loads((ROOT / "evidence/native-pid-candidate.json").read_text())
    assert candidate["status"] == "PREPARED_NOT_RUNTIME_VALIDATED"
    for field in ["image", "configuration"]:
        assert (
            hashlib.sha256(pathlib.Path(candidate[field]).read_bytes()).hexdigest()
            == candidate[field + "Sha256"]
        )
    assert (
        hashlib.sha256(
            pathlib.Path(candidate["runtimeBinary"]).read_bytes()
        ).hexdigest()
        == candidate["runtimeSha256"]
    )
    CONFIG = candidate["configuration"]
    runtime_type = candidate["runtimeType"]
    runtime_path = (
        str(pathlib.Path(candidate["runtimeBinary"]).parent) + ":" + runtime_path
    )
identifier = "nmt-poc-pid-" + suffix
directory = ROOT / "pid-retest" / suffix
directory.mkdir(parents=True, exist_ok=False)
mount = directory / "rootfs"
mount.mkdir()
evidence_path = ROOT / "evidence/native-pid-retest.json"
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "runId": suffix,
    "container": identifier,
    "requestedPidsMax": 128,
    "trustedGuestGuard": arguments.trusted_guest_guard,
    "candidateRuntime": arguments.candidate_runtime,
    "mixedUsers": arguments.mixed_users,
    "cases": {},
}
runtime_start_attempted = False
container_claimed = False
image_mounted = False


def save():
    evidence_path.write_text(json.dumps(report, indent=2) + "\n")


def run(label, arguments, timeout=60, required=True):
    started = time.monotonic()
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][label] = {
        "exit": result.returncode,
        "stdout": result.stdout[-14000:],
        "stderr": result.stderr[-3000:],
        "durationSeconds": round(time.monotonic() - started, 3),
    }
    save()
    if required and result.returncode:
        raise RuntimeError(label + " failed")
    return result


probe = r"""
const fs = require("node:fs");
const { spawn, spawnSync } = require("node:child_process");

function read(path) {
  try {
    return fs.readFileSync(path, "utf8").trim();
  } catch (error) {
    return error.code;
  }
}

async function main() {
  const before = {
    uid: process.getuid(),
    bootId: read("/proc/sys/kernel/random/boot_id"),
    cgroup: read("/proc/self/cgroup"),
    controllers: read("/sys/fs/cgroup/cgroup.controllers"),
    subtree: read("/sys/fs/cgroup/cgroup.subtree_control"),
    pidsMax: read("/sys/fs/cgroup/pids.max"),
    cpuMax: read("/sys/fs/cgroup/cpu.max"),
    memoryMax: read("/sys/fs/cgroup/memory.max"),
    pidsCurrent: read("/sys/fs/cgroup/pids.current"),
    procControllers: read("/proc/cgroups"),
    privileges: read("/proc/self/status").split("\n").filter((line) =>
      /^(CapEff|CapBnd|NoNewPrivs):/.test(line)
    ),
  };
  let limitOverrideDenied = false;
  let rootEscalationDenied = false;

  try {
    fs.writeFileSync("/sys/fs/cgroup/pids.max", "max");
  } catch (error) {
    limitOverrideDenied = ["EACCES", "EPERM", "EROFS"].includes(error.code);
  }

  if (process.getuid() !== 0) {
    try {
      process.setuid(0);
    } catch (error) {
      rootEscalationDenied = error.code === "EPERM";
    }
  }
  const remount = spawnSync("mount", ["-o", "remount,rw", "/sys/fs/cgroup"], {
    encoding: "utf8",
    timeout: 2000,
  });
  const remountDenied = remount.status !== null && remount.status !== 0;
  let spawned = 0;
  let denied = 0;
  const errors = [];
  const completions = [];
  const observedUsers = new Set();

  for (let index = 0; index < 150; index++) {
    const options = { stdio: "ignore" };

    if (__MIXED_USERS__ && index % 2 === 1) {
      options.uid = 1000;
      options.gid = 1000;
    }

    const child = spawn("/bin/sleep", ["5"], options);

    if (child.pid) {
      spawned += 1;
      const uid = read(`/proc/${child.pid}/status`).match(/^Uid:\s+(\d+)/m);

      if (uid) {
        observedUsers.add(Number(uid[1]));
      }
    }

    completions.push(new Promise((resolve) => {
      child.on("error", (error) => {
        if (error.code === "EAGAIN") {
          denied += 1;
        } else {
          errors.push(error.code);
        }
      });
      child.on("close", resolve);
    }));
  }

  const during = {
    pidsCurrent: read("/sys/fs/cgroup/pids.current"),
    pidsPeak: read("/sys/fs/cgroup/pids.peak"),
    pidsEvents: read("/sys/fs/cgroup/pids.events"),
  };

  await Promise.all(completions);
  const guardSafe = process.getuid() === 0 || rootEscalationDenied;
  const usersCovered = !__MIXED_USERS__ ||
    (observedUsers.has(0) && observedUsers.has(1000));
  const passed =
    before.pidsMax === "128" &&
    denied > 0 &&
    spawned < 128 &&
    limitOverrideDenied &&
    remountDenied &&
    guardSafe &&
    usersCovered &&
    errors.length === 0 &&
    Number(during.pidsPeak) <= 128 &&
    before.cpuMax === "50000 100000" &&
    before.memoryMax === "256000000";
  console.log(JSON.stringify({
    before,
    during,
    spawned,
    denied,
    errors,
    limitOverrideDenied,
    remountDenied,
    rootEscalationDenied,
    observedUsers: [...observedUsers],
    remountError: remount.stderr.slice(0, 300),
    passed,
  }));
  process.exitCode = passed ? 0 : 1;
}

main().catch(() => process.exit(2));
"""
probe = probe.replace("__MIXED_USERS__", "true" if arguments.mixed_users else "false")

try:
    runtime_start_attempted = True
    run(
        "startOwnedRuntime",
        [
            "systemd-run",
            "--unit=nmt-poc-20261116-containerd",
            "--collect",
            "--property=Delegate=yes",
            "--property=MemoryMax=10G",
            "--property=MemorySwapMax=0",
            "--property=CPUQuota=800%",
            "--property=TasksMax=1024",
            "--setenv=PATH="
            + runtime_path
            + ":/opt/kata/runtime-rs/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            str(ROOT / "bin/containerd"),
            "--config",
            str(ROOT / "containerd.toml"),
        ],
    )
    for attempt in range(30):
        if socket.exists():
            break
        time.sleep(0.2)
    assert socket.exists()
    assert (
        run(
            "verifyAbsentContainer",
            CTR + ["containers", "info", identifier],
            required=False,
        ).returncode
        != 0
    )
    container_claimed = True
    run(
        "mountCachedImage",
        CTR
        + [
            "images",
            "mount",
            "--rw",
            "docker.io/library/node:26.13.0-bookworm-slim",
            str(mount),
        ],
    )
    image_mounted = True
    spec = json.loads((ROOT / "controlled-spec.json").read_text())
    spec["root"]["path"] = str(mount)
    spec["process"]["args"] = ["node", "-e", probe]
    spec["linux"]["cgroupsPath"] = "/" + identifier
    spec["linux"]["resources"]["pids"] = {"limit": 128}
    spec["linux"]["resources"]["unified"] = {"pids.max": "128"}
    if arguments.trusted_guest_guard:
        # This is a candidate trusted bootstrap, never customer-supplied code.
        # It sets the existing leaf limit directly; enabling a subtree is not
        # required for this single-execution sandbox.
        guard = """
require("node:fs").writeFileSync("/sys/fs/cgroup/pids.max", "128");
process.setgroups([]);
process.setgid(1000);
process.setuid(1000);
"""
        spec["process"]["args"] = ["node", "-e", guard + probe]
        spec["process"]["noNewPrivileges"] = True
        for entry in spec["mounts"]:
            if entry["destination"] == "/sys/fs/cgroup":
                entry["options"] = ["rw", "nosuid", "nodev", "noexec"]
    spec_path = directory / "config.json"
    spec_path.write_text(json.dumps(spec, indent=2) + "\n")
    result = run(
        "nativePidBoundary",
        CTR
        + [
            "run",
            "--rm",
            "--runtime",
            runtime_type,
            "--runtime-config-path",
            CONFIG,
            "--config",
            str(spec_path),
            identifier,
        ],
        timeout=90,
        required=False,
    )
    report["status"] = "PASS" if result.returncode == 0 else "FAIL"
finally:
    if container_claimed:
        report["guestCleanup"] = remove_container(identifier)
    if image_mounted:
        run("unmountImage", CTR + ["images", "unmount", str(mount)])
    if runtime_start_attempted:
        run(
            "stopOwnedRuntime",
            ["systemctl", "stop", "nmt-poc-20261116-containerd.service"],
        )
    report["cleanup"] = {
        "guestTerminationProved": report.get("guestCleanup", {}).get(
            "terminationProved", False
        ),
        "rootfsUnmounted": not mount.is_mount(),
        "runtimeSocketRemoved": not socket.exists(),
    }
    save()

print(json.dumps(report))
raise SystemExit(
    0 if report.get("status") == "PASS" and all(report["cleanup"].values()) else 1
)
