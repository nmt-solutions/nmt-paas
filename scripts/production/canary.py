#!/usr/bin/python3 -I
"""Supervise the fixed, operator-owned Kata boot check."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import time

NAME = "nmt-preflight"
RUN = Path("/run/nmt")
GROUP = Path("/sys/fs/cgroup/system.slice/nmt-production-containerd.service/sandbox")
CTR = Path("/usr/local/bin/ctr")
SOCKET = Path("/run/containerd/containerd.sock")
KATA = Path("/etc/kata-containers/configuration.toml")
PROBE = Path("/opt/nmt/bundle/nmt-check")
SHIM = Path("/opt/nmt/bundle/containerd-shim-kata-v2")
QEMU = Path("/opt/kata/bin/qemu-system-x86_64")


def specification(root):
    readonly = ["nosuid", "nodev", "noexec", "ro"]
    return {
        "ociVersion": "1.1.0",
        "root": {"path": str(root), "readonly": True},
        "process": {
            "args": ["/check", "--canary"],
            "cwd": "/",
            "user": {"uid": 1000, "gid": 1000},
            "env": ["GOMAXPROCS=1"],
            "noNewPrivileges": True,
            "capabilities": {"bounding": [], "effective": [], "permitted": [],
                             "inheritable": [], "ambient": []},
            "rlimits": [{"type": "RLIMIT_CORE", "soft": 0, "hard": 0},
                        {"type": "RLIMIT_NOFILE", "soft": 1024, "hard": 1024}],
        },
        "mounts": [
            dict(type="proc", source="proc", destination="/proc", options=readonly),
            dict(type="tmpfs", source="tmpfs", destination="/dev",
                 options=["nosuid", "mode=755", "size=8m"]),
            dict(type="sysfs", source="sysfs", destination="/sys", options=readonly),
            dict(type="cgroup", source="cgroup", destination="/sys/fs/cgroup",
                 options=readonly),
        ],
        "linux": {
            "cgroupsPath": "/sandbox",
            "namespaces": [{"type": name} for name in
                           ("pid", "ipc", "uts", "mount", "network", "cgroup")],
            "resources": {"cpu": {"quota": 50000, "period": 100000},
                          "memory": {"limit": 256000000, "swap": 256000000},
                          "pids": {"limit": 128}},
        },
    }


def ctr(*args, timeout=8):
    command = [CTR, "--address", SOCKET, "--namespace", NAME, *args]
    return subprocess.run(command, check=True, timeout=timeout, text=True,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          env={"PATH": "/usr/local/bin:/usr/bin:/usr/sbin"}).stdout


def identities():
    # Inspect only the dedicated daemon's sandbox, never the management VM
    # or a customer's independently owned execution group.
    procs = (GROUP / "cgroup.procs").read_text().split()
    paths = [Path("/proc") / str(int(pid)) for pid in procs]
    shim, = [p for p in paths if (p / "exe").samefile(SHIM)]
    qemu, = [p for p in paths if (p / "exe").samefile(QEMU)]
    args = (shim / "cmdline").read_bytes().split(b"\0")
    if args.count(b"-id") != 1 or args[args.index(b"-id") + 1] != NAME.encode():
        raise RuntimeError("Unexpected Kata shim identity")
    if "PPid:\t" + shim.name not in (qemu / "status").read_text().splitlines():
        raise RuntimeError("Unexpected QEMU parent")
    return {"shim": shim.name, "qemu": qemu.name}


def running():
    for row in ctr("tasks", "list").splitlines():
        fields = row.split()
        if len(fields) == 3 and fields[0] == NAME and fields[2] == "RUNNING":
            return True
    return False


def monitor(stopping):
    expected = identities()
    if not running():
        raise RuntimeError("Kata canary did not start")
    # A running VMM alone cannot attest that Kata applied the OCI limits.
    # Wait for the fixed guest probe to read its own cgroup before publishing.
    ctr("tasks", "exec", "--exec-id", "check-limits", "--user", "1000:1000",
        NAME, "/check", "--verify-canary")
    if not running() or identities() != expected:
        raise RuntimeError("Kata canary changed identity during verification")
    markers = []
    try:
        for name, pid in expected.items():
            path = RUN / ("preflight-" + name + ".pid")
            with path.open("x") as stream:
                markers.append(path)
                stream.write(pid + "\n")
        while not stopping.wait(5):
            if not running() or identities() != expected:
                raise RuntimeError("Kata canary stopped or changed identity")
    finally:
        for path in markers:
            path.unlink(missing_ok=True)


def supervise(stopping):
    # Never claim or tear down a pre-existing task after an interrupted launch.
    deadline = time.monotonic() + 15
    while not SOCKET.is_socket():
        if stopping.wait(0.1):
            return
        if time.monotonic() > deadline:
            raise RuntimeError("Canary containerd is unavailable")
    if ctr("containers", "list", "--quiet").strip():
        raise RuntimeError("Inspect the existing canary before restarting")
    with tempfile.TemporaryDirectory(dir=RUN, prefix="canary-") as work:
        root = Path(work) / "guest"
        root.mkdir()
        root.chmod(0o755)
        for name in ("proc", "dev", "sys"):
            (root / name).mkdir()
            (root / name).chmod(0o755)
        shutil.copyfile(PROBE, root / "check")
        (root / "check").chmod(0o555)
        spec = Path(work) / "spec.json"
        spec.write_text(json.dumps(specification(root)))
        ctr("containers", "create", "--runtime", "io.containerd.kata.v2",
            "--runtime-config-path", KATA, "--config", spec, NAME)
        try:
            ctr("tasks", "start", "--detach", "--null-io", NAME, timeout=30)
            monitor(stopping)
        finally:
            if NAME in ctr("tasks", "list", "--quiet").splitlines():
                ctr("tasks", "delete", "--force", NAME, timeout=15)
            ctr("containers", "delete", NAME)


def main():
    if os.geteuid() != 0 or RUN.is_symlink() or RUN.stat().st_uid != 0 or RUN.stat().st_mode & 0o077:
        raise RuntimeError("Expected the private runtime directory")
    os.umask(0o077)
    stopping = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    signal.signal(signal.SIGINT, lambda *_: stopping.set())
    with (RUN / "canary.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        supervise(stopping)


if __name__ == "__main__":
    main()
