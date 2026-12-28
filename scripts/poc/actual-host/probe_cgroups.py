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
spec_path = ROOT / "workload-spec.json"
commands = [
    "uname -r",
    "cat /proc/sys/kernel/random/boot_id",
    "cat /proc/meminfo | head -n 3",
    "cat /sys/fs/cgroup/cpu.max",
    "cat /sys/fs/cgroup/memory.max",
    "cat /sys/fs/cgroup/pids.max",
    "cat /sys/fs/cgroup/cgroup.controllers",
    "cat /proc/self/cgroup",
]
base = CTR + [
    "run",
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
]
dump = subprocess.run(
    base
    + [
        "--dump-config",
        str(spec_path),
        "docker.io/library/alpine:3.23",
        "nmt-poc-spec-template",
        "/bin/sh",
        "-c",
        "; ".join(commands),
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report = {
    "dump": {"exit": dump.returncode, "stdout": dump.stdout, "stderr": dump.stderr}
}
spec = json.loads(spec_path.read_text())
report["originalResources"] = spec["linux"]["resources"]
spec["mounts"].append(
    {
        "destination": "/sys/fs/cgroup",
        "type": "cgroup2",
        "source": "cgroup",
        "options": ["nosuid", "noexec", "nodev", "ro"],
    }
)
spec["linux"]["resources"]["pids"] = {"limit": 128}
spec_path.write_text(json.dumps(spec, indent=2))
result = subprocess.run(
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--config",
        str(spec_path),
        "docker.io/library/alpine:3.23",
        "nmt-poc-cgroup-probe",
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report["probe"] = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr,
}
(ROOT / "evidence/cgroup-probe.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
