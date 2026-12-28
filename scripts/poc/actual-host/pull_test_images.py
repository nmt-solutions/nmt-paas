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
report = {}
for image in [
    "docker.io/library/node:26.13.0-bookworm-slim",
    "docker.io/library/postgres:18.6-bookworm",
    "docker.io/moby/buildkit:v0.34.2-rootless",
    "docker.io/library/registry:3",
]:
    result = subprocess.run(
        CTR + ["images", "pull", "--platform", "linux/amd64", image],
        capture_output=True,
        text=True,
        timeout=500,
        check=False,
    )
    report[image] = {
        "exit": result.returncode,
        "stdout": result.stdout[-1800:],
        "stderr": result.stderr[-1800:],
    }
    (ROOT / "evidence/test-images.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
