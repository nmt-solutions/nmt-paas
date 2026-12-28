import json
import select
import subprocess
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

identifier = "nmt-poc-cancel-build"
rootfs = ROOT / "mounts/cancel-builder-root"
rootfs.mkdir()
mounted = command(
    CTR
    + [
        "images",
        "mount",
        "--rw",
        "docker.io/moby/buildkit:v0.34.2-rootless",
        str(rootfs),
    ]
)
assert mounted["exit"] == 0
spec = json.loads((ROOT / "builder-unmasked-spec.json").read_text())
spec["root"]["path"] = str(rootfs)
spec["linux"]["cgroupsPath"] = "/" + identifier
spec["process"]["args"][-1] = spec["process"]["args"][-1].replace(
    "/scratch/built.oci.tar", "/scratch/cancelled-output.oci.tar"
)
spec_path = ROOT / "cancel-build-spec.json"
spec_path.write_text(json.dumps(spec, indent=2))
report = {
    "scope": "Cancel a real rootless BuildKit solve during context transfer in its own disposable Kata VM; retain the worker process sandbox."
}
process = None

try:
    process = subprocess.Popen(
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
            identifier,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    deadline = time.monotonic() + 60
    output = b""
    while time.monotonic() < deadline and process.poll() is None:
        readable, _, _ = select.select([process.stdout], [], [], 0.5)
        if not readable:
            continue
        block = process.stdout.read1(8192)
        if not block:
            break
        output = (output + block)[-32000:]
        if b"load build context" in output:
            report["realSolveReachedContextTransfer"] = True
            break
    started = time.monotonic()
    report["cancellation"] = remove_container(identifier)
    report["terminationSeconds"] = time.monotonic() - started
    remaining, _ = process.communicate(timeout=15)
    report["executionExit"] = process.returncode
    report["logTail"] = (output + remaining)[-10000:].decode(errors="replace")
    report["withinThirtySecondGrace"] = report["terminationSeconds"] <= 30
finally:
    report["cleanup"] = remove_container(identifier)
    report["unmount"] = command(CTR + ["images", "unmount", str(rootfs)])
    (ROOT / "evidence/build-cancellation.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )

print(json.dumps(report))
