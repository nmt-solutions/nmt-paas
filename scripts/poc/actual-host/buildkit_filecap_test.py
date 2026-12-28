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
mount = ROOT / "mounts/buildkit-filecaps-runtime"
mount.mkdir(parents=True, exist_ok=True)
subprocess.run(
    CTR + ["images", "mount", "docker.io/moby/buildkit:v0.34.2-rootless", str(mount)],
    check=True,
    capture_output=True,
)
report = {
    "hostFileCapabilities": subprocess.run(
        ["getcap", str(mount / "usr/bin/newuidmap"), str(mount / "usr/bin/newgidmap")],
        capture_output=True,
        text=True,
        check=False,
    ).stdout
}
subprocess.run(CTR + ["images", "unmount", str(mount)], check=True, capture_output=True)
command = """
set -eu
id
printf 'setting guest-only UID/GID helper modes\n'
chmod u+s /usr/bin/newuidmap /usr/bin/newgidmap
mkdir -p /tmp/runtime1000
chown 1000:1000 /tmp/runtime1000
chmod 700 /tmp/runtime1000
su user -s /bin/sh -c 'XDG_RUNTIME_DIR=/tmp/runtime1000 rootlesskit --net=host buildkitd --root /tmp/nmt-buildkit --addr unix:///tmp/nmt-buildkit.sock --oci-worker-snapshotter=native --containerd-worker=false' > /tmp/buildkit.log 2>&1 &
builder=$!
for i in $(seq 1 24); do
    if [ -S /tmp/nmt-buildkit.sock ]; then break; fi
    if ! kill -0 "$builder" 2>/dev/null; then break; fi
    sleep 0.25
done
cat /tmp/buildkit.log
if [ -S /tmp/nmt-buildkit.sock ]; then
    su user -s /bin/sh -c 'buildctl --addr unix:///tmp/nmt-buildkit.sock debug workers -v'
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
        "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml",
        "--memory-limit",
        "2000000000",
        "--cpu-quota",
        "100000",
        "--cpu-period",
        "100000",
        "--allow-new-privs",
        "--user",
        "0:0",
        "docker.io/moby/buildkit:v0.34.2-rootless",
        "nmt-poc-rootless-filecap-runtime",
        "/bin/sh",
        "-c",
        command,
    ],
    capture_output=True,
    text=True,
    timeout=120,
    check=False,
)
report["guestOnlySetuidExperiment"] = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr,
}
(ROOT / "evidence/buildkit-filecap-runtime-dir.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
