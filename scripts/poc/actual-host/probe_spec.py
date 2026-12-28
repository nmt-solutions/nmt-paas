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
mount = ROOT / "mounts/alpine-spec"
mount.mkdir(parents=True, exist_ok=True)
report = {}


def run(label, arguments):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=90, check=False
    )
    report[label] = {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    }
    return result


run(
    "mount",
    CTR + ["images", "mount", "--rw", "docker.io/library/alpine:3.23", str(mount)],
)
spec = json.loads((ROOT / "workload-spec.json").read_text())
spec["root"]["path"] = str(mount)
spec["linux"]["cgroupsPath"] = "/nmt-poc-spec-controlled"
spec["process"]["args"] = [
    "/bin/sh",
    "-c",
    "cat /sys/fs/cgroup/cpu.max; cat /sys/fs/cgroup/memory.max; cat /sys/fs/cgroup/pids.max; cat /proc/self/cgroup",
]
path = ROOT / "controlled-spec.json"
path.write_text(json.dumps(spec, indent=2))
run(
    "run",
    CTR
    + [
        "run",
        "--rm",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        CONFIG,
        "--config",
        str(path),
        "nmt-poc-spec-controlled",
    ],
)
run("unmount", CTR + ["images", "unmount", str(mount)])
(ROOT / "evidence/controlled-spec.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
