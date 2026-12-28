import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
script = """
set -eu
printf 'guest cmdline: '; cat /proc/cmdline
printf '\nself cgroup: '; cat /proc/self/cgroup
printf '\nmounts:\n'; cat /proc/mounts
printf '\ncgroup directory:\n'; ls -la /sys/fs/cgroup || true
printf '\nlimits:\n'; cat /proc/self/limits
printf '\nnetwork:\n'; ip addr; ip route; ip -6 route
printf '\ndevices:\n'; ls /dev
"""
result = subprocess.run(
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        "nmt-poc-inspect-guest",
        "/bin/sh",
        "-c",
        script,
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report = {
    "guest": {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    }
}
(ROOT / "evidence/guest-inspection.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
