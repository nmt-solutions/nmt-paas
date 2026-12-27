"""One offline Kata solve for the administrator's synthetic bridge check."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid


OFFLINE = Path("/opt/nmt/build/offline")
KATA = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"


def run(*args, timeout=15, check=True):
    return subprocess.run(args, check=check, timeout=timeout, capture_output=True)


def specification(work):
    readonly = ["nosuid", "nodev", "noexec", "ro"]
    mounts = [
        dict(type="tmpfs", source="tmpfs", destination="/dev",
             options=["nosuid", "mode=755", "size=16m"]),
        dict(type="devpts", source="devpts", destination="/dev/pts",
             options=["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"]),
        dict(type="tmpfs", source="shm", destination="/dev/shm",
             options=["nosuid", "nodev", "noexec", "mode=1777", "size=16m"]),
        dict(type="proc", source="proc", destination="/proc", options=readonly[:-1]),
        dict(type="sysfs", source="sysfs", destination="/sys", options=readonly),
        dict(type="cgroup", source="cgroup", destination="/sys/fs/cgroup", options=readonly),
        dict(type="tmpfs", source="tmpfs", destination="/tmp",
             options=["nosuid", "nodev", "mode=1777", "size=64m"]),
        dict(type="tmpfs", source="tmpfs", destination="/run/buildkit",
             options=["nosuid", "nodev", "noexec", "mode=700", "uid=1000", "gid=1000", "size=4m"]),
    ]
    for source, destination in (("context", "/context"), ("secrets", "/run/nmt-build"),
                                ("data", "/scratch")):
        flags = ["rw", "nodev", "nosuid"] if source == "data" else readonly
        mounts.append(dict(type="bind", source=str(work / source),
                           destination=destination, options=["bind", *flags]))
    # Avoid nested snapshot copies over virtiofs. This volatile worker root
    # is charged to guest RAM. Only the export and local cache leave the VM.
    mounts.append(dict(type="tmpfs", source="tmpfs", destination="/scratch/worker",
                       options=["nosuid", "nodev", "mode=700", "uid=1000", "gid=1000", "size=1300m"]))
    return {
        "ociVersion": "1.1.0",
        "root": {"path": str(work / "guest"), "readonly": True},
        "mounts": mounts,
        "process": {
            "cwd": "/", "user": {"uid": 1000, "gid": 1000},
            "args": ["/nmt/build", str(int(time.time() * 1000) + 160000), "120000000"],
            "env": ["GOMAXPROCS=2"],
            "capabilities": {"bounding": ["CAP_SETUID", "CAP_SETGID"],
                             "effective": [], "permitted": [], "inheritable": [], "ambient": []},
            "rlimits": [{"type": "RLIMIT_CORE", "soft": 0, "hard": 0}],
        },
        "linux": {
            "cgroupsPath": "/sandbox",
            "namespaces": [{"type": name} for name in
                           ("pid", "ipc", "uts", "mount", "network", "cgroup")],
            "resources": {"cpu": {"quota": 100000, "period": 100000},
                          "memory": {"limit": 2000003072, "swap": 2000003072},
                          "pids": {"limit": 512}},
        },
    }


def solve(work):
    identity = "nmt-build-" + uuid.uuid4().hex[:14]
    unit = identity + ".service"
    address = "/run/nmt/" + identity + ".sock"
    spec = work / "spec.json"
    run("findmnt", "-n", "-M", "/var/lib/nmt/capacity", "-O", "nosuid,nodev")
    # Kata may populate mount points during boot. Give each VM its own copy.
    def exclude(path, names):
        if Path(path) == OFFLINE / "guest/dev":
            return names
        if Path(path) == OFFLINE / "guest/nmt":
            return ("base",)
        return ()

    shutil.copytree(OFFLINE / "guest", work / "guest", symlinks=True, ignore=exclude)
    shutil.copytree(OFFLINE / "qa-base", work / "guest/nmt/base")
    # virtiofs does not forward the file capabilities. Only the disposable
    # guest copy on the host's nosuid volume may use the mapping helpers.
    for helper in ("newuidmap", "newgidmap"):
        target = work / "guest/usr/bin" / helper
        os.removexattr(target, "security.capability")
        target.chmod(0o4755)
    spec.write_text(json.dumps(specification(work)))
    ctr = [OFFLINE / "bin/ctr", "--address", address, "--namespace", identity]
    run("systemd-run", "--quiet", "--collect", "--service-type=exec", "--unit=" + unit,
        "-p", "RuntimeMaxSec=180", "-p", "PrivateNetwork=yes", "-p", "KillMode=control-group",
        "-p", "TimeoutStopSec=3", "-p", "MemoryMax=3500M", "-p", "MemorySwapMax=0",
        "-p", "TasksMax=768", "-p", "CPUQuota=200%", "-p", "ProtectControlGroups=private",
        "-p", "Delegate=yes", "-p", "DelegateSubgroup=control",
        "--setenv=PATH=/opt/kata/runtime-rs/bin:/usr/local/bin:/usr/sbin:/usr/bin",
        OFFLINE / "bin/containerd", "--config", OFFLINE / "containerd.toml",
        "--address", address, "--root", work / "root", "--state", "/run/nmt/" + identity)
    try:
        for _ in range(60):
            if Path(address).is_socket():
                break
            time.sleep(0.1)
        start = run(*ctr, "run", "--detach", "--null-io", "--runtime",
                    "io.containerd.kata.v2", "--runtime-config-path", KATA, "--config",
                    spec, identity, check=False, timeout=30)
        if start.returncode:
            raise RuntimeError("Kata startup failed")
        deadline = time.monotonic() + 145
        while time.monotonic() < deadline:
            if (work / "data/export.oci").is_file():
                break
            if b"RUNNING" not in run(*ctr, "tasks", "list").stdout:
                raise RuntimeError("Builder exited without an export")
            time.sleep(0.5)
        else:
            raise RuntimeError("No complete OCI export before deadline")
    finally:
        run(*ctr, "tasks", "kill", "--signal", "SIGKILL", identity, check=False)
        run(*ctr, "tasks", "delete", "--force", identity, check=False)
        run(*ctr, "containers", "delete", identity, check=False)
        run("systemctl", "stop", unit, check=False)
        if run("systemctl", "is-active", unit, check=False).stdout.strip() != b"inactive":
            raise RuntimeError("Could not confirm shutdown")
        Path(address).unlink(missing_ok=True)
        shutil.rmtree(Path("/run/nmt") / identity, ignore_errors=True)
    # A remount fails if any writer is still attached. Do not read any guest
    # paths until the sandbox has stopped and its filesystem is sealed.
    run("mount", "-o", "remount,ro,nosuid,nodev,noexec", work / "data")


if __name__ == "__main__":
    directory = Path(sys.argv[1]).resolve(strict=True)
    if os.geteuid() or directory.parent != Path("/var/lib/nmt/capacity/bridge"):
        raise SystemExit("Expected a private rehearsal directory")
    solve(directory)
