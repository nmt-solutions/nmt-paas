import io
import json
import pathlib
import shutil
import stat
import subprocess
import tarfile
import tempfile

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
canary = (ROOT / "build-fixtures/build-secret").read_bytes()
report = {"cacheScan": {"files": 0, "bytes": 0, "leaks": []}, "archiveCases": {}}


def contains_canary(path):
    tail = b""
    with path.open("rb") as source:
        while block := source.read(1024 * 1024):
            if canary in tail + block:
                return True
            tail = block[-len(canary) :]
    return False


for path in (ROOT / "build-scratch").rglob("*"):
    if not stat.S_ISREG(path.lstat().st_mode):
        continue
    report["cacheScan"]["files"] += 1
    report["cacheScan"]["bytes"] += path.stat().st_size
    if contains_canary(path):
        report["cacheScan"]["leaks"].append(
            str(path.relative_to(ROOT / "build-scratch"))
        )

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
        "256000000",
        "--cpu-quota",
        "50000",
        "--cpu-period",
        "100000",
        "docker.io/library/alpine:3.23",
        "nmt-poc-foreign-cache",
        "/bin/sh",
        "-c",
        "test ! -e /scratch/cache && test ! -e /context && test ! -e /fixtures/build-secret && test ! -e /run/containerd/containerd.sock && echo foreign-cache-and-management-secrets-absent",
    ],
    capture_output=True,
    text=True,
    timeout=90,
    check=False,
)
report["foreignGuest"] = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr,
}

for name, member_name, link in [
    ("parentTraversal", "../../outside", None),
    ("absolutePath", "/absolute-outside", None),
    ("symlinkEscape", "escape", "/etc"),
]:
    payload = io.BytesIO()
    with tarfile.open(fileobj=payload, mode="w") as archive:
        member = tarfile.TarInfo(member_name)
        if link:
            member.type = tarfile.SYMTYPE
            member.linkname = link
            archive.addfile(member)
        else:
            member.size = 1
            archive.addfile(member, io.BytesIO(b"x"))
    payload.seek(0)
    target = pathlib.Path(tempfile.mkdtemp(prefix="archive-negative-", dir=ROOT))
    try:
        with tarfile.open(fileobj=payload) as archive:
            # Production must reject absolute names, rather than silently strip
            # their leading slash. Validate size before any extraction begins.
            members = archive.getmembers()
            if any(
                pathlib.PurePosixPath(member.name).is_absolute() for member in members
            ):
                raise tarfile.FilterError("Absolute member rejected")
            if sum(member.size for member in members) > 1000000000:
                raise tarfile.FilterError("Output bound exceeded")
            archive.extractall(target, filter="data")
        report["archiveCases"][name] = {"rejected": False}
    except tarfile.FilterError as error:
        report["archiveCases"][name] = {
            "rejected": True,
            "errorType": type(error).__name__,
        }
    finally:
        assert target.resolve().parent == ROOT.resolve()
        shutil.rmtree(target)

report["archiveBoundary"] = (
    "Standalone trusted-import contract fixture using Python data-filter extraction; not a completed production artifact gateway"
)
(ROOT / "evidence/secrets-and-archives.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
