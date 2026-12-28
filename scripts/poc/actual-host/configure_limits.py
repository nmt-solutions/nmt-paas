import hashlib
import json
import pathlib
import re
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CONFIG = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
assert pathlib.Path("/opt/kata/OWNED_BY_NMT_POC_20261116").exists()
original = CONFIG.read_text()
backup = ROOT / "evidence/shipped-qemu-configuration.toml"
if not backup.exists():
    backup.write_text(original)
updated = re.sub(
    r"^overhead_memory\s*=.*$", "overhead_memory = 256", original, flags=re.MULTILINE
)
updated = re.sub(
    r"^overhead_vcpus\s*=.*$", "overhead_vcpus = 0.25", updated, flags=re.MULTILINE
)
updated = re.sub(
    r"^enable_annotations\s*=.*$",
    "enable_annotations = []",
    updated,
    flags=re.MULTILINE,
)
CONFIG.write_text(updated)
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
result = subprocess.run(
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        str(CONFIG),
        "--mount",
        "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
        "--memory-limit",
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        "nmt-poc-cgroup-visible",
        "/bin/sh",
        "-c",
        "cat /proc/meminfo | head -n 3; cat /sys/fs/cgroup/cpu.max; cat /sys/fs/cgroup/memory.max; cat /sys/fs/cgroup/pids.max; cat /sys/fs/cgroup/cgroup.controllers",
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report = {
    "configurationSha256": hashlib.sha256(updated.encode()).hexdigest(),
    "guestOverheadMiB": 256,
    "guestOverheadVcpus": 0.25,
    "customerAnnotations": [],
    "probe": {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    },
}
(ROOT / "evidence/limits-configuration.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
