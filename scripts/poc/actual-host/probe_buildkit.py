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
command = """
set -eu
id
buildkitd --version
rootlesskit --version
printf '\nuser namespace configuration:\n'
cat /proc/sys/user/max_user_namespaces
cat /etc/subuid /etc/subgid
printf '\nrootless worker probe:\n'
rootlesskit --net=host buildkitd --root /tmp/nmt-buildkit --addr unix:///tmp/nmt-buildkit.sock --oci-worker-snapshotter=native --containerd-worker=false > /tmp/buildkit.log 2>&1 &
builder=$!
for i in $(seq 1 20); do
    if [ -S /tmp/nmt-buildkit.sock ]; then break; fi
    if ! kill -0 "$builder" 2>/dev/null; then break; fi
    sleep 0.25
done
cat /tmp/buildkit.log
if [ -S /tmp/nmt-buildkit.sock ]; then
    buildctl --addr unix:///tmp/nmt-buildkit.sock debug workers -v
    kill "$builder"
    wait "$builder" || true
else
    exit 42
fi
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
        "2000000000",
        "--cpu-quota",
        "100000",
        "--cpu-period",
        "100000",
        "--allow-new-privs",
        "--user",
        "1000:1000",
        "docker.io/moby/buildkit:v0.34.2-rootless",
        "nmt-poc-rootless-buildkit-retry",
        "/bin/sh",
        "-c",
        command,
    ],
    capture_output=True,
    text=True,
    timeout=120,
    check=False,
)
report = {
    "rootlessWorker": {
        "exit": result.returncode,
        "stdout": result.stdout,
        "stderr": result.stderr,
    },
    "processSandboxDisabled": False,
}
(ROOT / "evidence/buildkit-probe-uidmap.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
