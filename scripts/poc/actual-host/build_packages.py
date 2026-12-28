import gzip
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
sys.path.insert(0, str(ROOT))
from scratch_quota import prepare_scratch

CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {
    "cases": {},
    "fixture": "ordinary dependency-free Node frontend/backend/TypeScript task packages; offline trusted source fixture",
    "processSandboxDisabled": False,
}


def run(name, arguments, timeout=180):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-5000:],
        "stderr": result.stderr[-10000:],
    }
    (ROOT / "evidence/package-build.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    return result


context = ROOT / "build-context"
context.mkdir(exist_ok=True)
mount = ROOT / "mounts/node-build-base"
mount.mkdir(parents=True, exist_ok=True)
if not (context / "node-rootfs").exists():
    assert (
        run(
            "mountNodeRoot",
            CTR
            + [
                "images",
                "mount",
                "docker.io/library/node:26.13.0-bookworm-slim",
                str(mount),
            ],
        ).returncode
        == 0
    )
    shutil.copytree(mount, context / "node-rootfs", symlinks=True)
    run("unmountNodeRoot", CTR + ["images", "unmount", str(mount)])

# This is an offline rootfs fixture, rather than an unprivileged read of an
# imported base image. Its source files must be readable by the rootless user.
for source in [context / "node-rootfs", *(context / "node-rootfs").rglob("*")]:
    os.chown(source, 1000, 1000, follow_symlinks=False)
(context / "Dockerfile").write_text(
    """
FROM scratch
COPY node-rootfs/ /
WORKDIR /app
COPY build.mjs /app/build.mjs
COPY task.ts /app/task.ts
RUN --mount=type=secret,id=poc test -s /run/secrets/poc && test ! -S /run/containerd/containerd.sock && test ! -S /var/run/docker.sock && node /app/build.mjs
CMD ["node", "/app/dist/smoke.mjs"]
""".lstrip()
)
(context / "build.mjs").write_text(
    """
import { mkdir, writeFile } from 'node:fs/promises';

await mkdir('/app/dist', { recursive: true });
await writeFile('/app/dist/index.html', '<!doctype html><title>NMT frontend fixture</title><h1>Built in Kata</h1>');
await writeFile('/app/dist/server.mjs', `export const handle = () => ({ status: 200, body: 'backend-ok' });\n`);
await writeFile('/app/dist/smoke.mjs', `
import { readFile } from 'node:fs/promises';
import { handle } from './server.mjs';
import { greet } from '../task.ts';

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
if (!html.includes('Built in Kata') || handle().status !== 200 || greet('POC') !== 'Hello POC') {
    throw new Error('Built package verification failed');
}
console.log(JSON.stringify({ frontend: 'ok', backend: 'ok', task: 'ok', node: process.version }));
`);
console.log('frontend-backend-task-built');
""".lstrip()
)
(context / "task.ts").write_text(
    """
export function greet(name: string): string {
    return `Hello ${name}`;
}
""".lstrip()
)

fixtures = ROOT / "build-fixtures"
fixtures.mkdir(exist_ok=True)
canary = b"NMT_SYNTHETIC_EXPLICIT_BUILD_SECRET_20261116_7ad3b4"
(fixtures / "build-secret").write_bytes(canary)
(fixtures / "build-secret").chmod(0o644)
scratch, report["scratchQuota"] = prepare_scratch(ROOT, 2_000_000_000)
script = """
set -eu
chmod u+s /usr/bin/newuidmap /usr/bin/newgidmap
mkdir -p /tmp/runtime1000
chown 1000:1000 /tmp/runtime1000
chmod 700 /tmp/runtime1000
su user -s /bin/sh -c 'XDG_RUNTIME_DIR=/tmp/runtime1000 rootlesskit --net=host buildkitd --root /scratch/cache --addr unix:///tmp/nmt-buildkit.sock --oci-worker-snapshotter=native --containerd-worker=false --oci-worker-gc-keepstorage=1000' > /scratch/buildkit.log 2>&1 &
builder=$!
trap 'kill "$builder" 2>/dev/null || true' EXIT
for i in $(seq 1 40); do
    if grep -q 'running server on' /scratch/buildkit.log; then break; fi
    if ! kill -0 "$builder" 2>/dev/null; then cat /scratch/buildkit.log; exit 42; fi
    sleep 0.25
done
su user -s /bin/sh -c 'buildctl --addr unix:///tmp/nmt-buildkit.sock debug workers -v'
su user -s /bin/sh -c 'timeout 580 buildctl --addr unix:///tmp/nmt-buildkit.sock build --frontend dockerfile.v0 --local context=/context --local dockerfile=/context --secret id=poc,src=/fixtures/build-secret --output type=oci,name=nmt-poc-built:20261116,dest=/scratch/built.oci.tar'
"""
builder_root = ROOT / "mounts/buildkit-unmasked-root"
builder_root.mkdir(exist_ok=True)
assert (
    run(
        "mountBuilderRoot",
        CTR
        + [
            "images",
            "mount",
            "--rw",
            "docker.io/moby/buildkit:v0.34.2-rootless",
            str(builder_root),
        ],
    ).returncode
    == 0
)
spec = json.loads((ROOT / "workload-spec.json").read_text())
spec["root"]["path"] = str(builder_root)
spec["process"]["args"] = ["/bin/sh", "-c", script]
spec["process"]["noNewPrivileges"] = False
spec["linux"]["resources"]["memory"]["limit"] = 2000003072
spec["linux"]["resources"]["cpu"]["quota"] = 100000
spec["linux"]["cgroupsPath"] = "/nmt-poc-builder-unmasked"
# Only this disposable builder guest receives unmasked proc paths. Host proc,
# devices, security controls and the build worker process sandbox are unchanged.
spec["linux"]["maskedPaths"] = []
spec["linux"]["readonlyPaths"] = []
for source, destination, readonly in [
    (context, "/context", True),
    (fixtures, "/fixtures", True),
    (scratch, "/scratch", False),
]:
    spec["mounts"].append(
        {
            "type": "bind",
            "source": str(source),
            "destination": destination,
            "options": ["rbind", "ro" if readonly else "rw"],
        }
    )
spec_path = ROOT / "builder-unmasked-spec.json"
spec_path.write_text(json.dumps(spec, indent=2))
try:
    result = run(
        "buildInKata",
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
            "nmt-poc-builder-unmasked",
        ],
        timeout=650,
    )
finally:
    run("unmountBuilderRoot", CTR + ["images", "unmount", str(builder_root)])
archive = scratch / "built.oci.tar"
if result.returncode == 0 and archive.exists():
    report["ociArchive"] = {
        "sha256": hashlib.file_digest(archive.open("rb"), "sha256").hexdigest(),
        "bytes": archive.stat().st_size,
    }
    leaks = []
    with tarfile.open(archive) as outer:
        for member in outer.getmembers():
            if not member.isfile():
                continue
            stream = outer.extractfile(member)
            content = stream.read()
            if canary in content:
                leaks.append(member.name)
            if content[:2] == b"\x1f\x8b" and canary in gzip.decompress(content):
                leaks.append(member.name + ":decompressed")
    report["secretLayerLeaks"] = leaks
    run(
        "importBuiltOci",
        CTR + ["images", "import", "--platform", "linux/amd64", str(archive)],
    )
    images = subprocess.run(
        CTR + ["images", "ls", "-q"], capture_output=True, text=True, check=False
    ).stdout.splitlines()
    report["builtImageNames"] = [image for image in images if "nmt-poc-built" in image]
    if report["builtImageNames"]:
        run(
            "runBuiltPackages",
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
                report["builtImageNames"][0],
                "nmt-poc-built-smoke",
                "node",
                "/app/dist/smoke.mjs",
            ],
        )

(ROOT / "evidence/package-build.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
