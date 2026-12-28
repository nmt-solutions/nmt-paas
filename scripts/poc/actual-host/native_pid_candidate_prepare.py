"""Inject the built agent into an owned image copy and write a separate config."""

import hashlib
import json
import pathlib
import re
import struct
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
DIRECTORY = ROOT / "pid-candidate-20261117"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
assert (DIRECTORY / "OWNED_BY_NMT_POC").is_file()
build = json.loads((ROOT / "evidence/native-pid-build.json").read_text())
assert build["status"] == "BUILT_NOT_RUNTIME_VALIDATED"
for entry in build["binaries"].values():
    assert (
        hashlib.sha256(pathlib.Path(entry["path"]).read_bytes()).hexdigest()
        == entry["sha256"]
    )

original_configuration = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
original_image = pathlib.Path(
    "/opt/kata/share/kata-containers/kata-containers.img"
).resolve()
assert str(original_image).startswith("/opt/kata/share/kata-containers/")
image = DIRECTORY / "kata-pid-candidate.img"
assert not image.exists()
original_sha = hashlib.sha256(original_image.read_bytes()).hexdigest()
subprocess.run(
    ["cp", "--reflink=auto", "--sparse=always", str(original_image), str(image)],
    check=True,
)
assert hashlib.sha256(image.read_bytes()).hexdigest() == original_sha
with image.open("rb") as stream:
    mbr = stream.read(512)
assert mbr[510:512] == b"\x55\xaa"
partition = mbr[446:462]
assert partition[4] == 0x83
offset, sectors = struct.unpack("<II", partition[8:16])
offset *= 512
size = sectors * 512
assert offset > 0 and size > 0 and offset + size <= image.stat().st_size
agent = pathlib.Path(build["binaries"]["kata-agent"]["path"])
loop = subprocess.check_output(
    [
        "losetup",
        "--find",
        "--show",
        "--offset",
        str(offset),
        "--sizelimit",
        str(size),
        str(image),
    ],
    text=True,
).strip()
assert re.fullmatch(r"/dev/loop[0-9]+", loop)
sysfs = pathlib.Path("/sys/class/block") / pathlib.Path(loop).name / "loop"
assert (
    pathlib.Path((sysfs / "backing_file").read_text().strip()).resolve()
    == image.resolve()
)
assert int((sysfs / "offset").read_text()) == offset
report = {
    "scope": "Experimental image/config only; installed Kata image, config and runtime retained",
    "originalImageSha256": original_sha,
    "sourceCommit": build["sourceCommit"],
    "patchSha256": build["patchSha256"],
    "rootPartitionOffset": offset,
    "rootPartitionBytes": size,
    "commands": {},
}


def debug(label, request):
    result = subprocess.run(
        ["debugfs", "-w", "-R", request, loop],
        capture_output=True,
        text=True,
        check=True,
    )
    report["commands"][label] = result.stdout + result.stderr
    return result.stdout


try:
    original_stat = debug("originalAgentStat", "stat /usr/bin/kata-agent")
    assert "Inode:" in original_stat and "Type: regular" in original_stat
    debug("removeCopiedAgent", "rm /usr/bin/kata-agent")
    debug("writeCandidateAgent", "write " + str(agent) + " /usr/bin/kata-agent")
    debug("setCandidateMode", "set_inode_field /usr/bin/kata-agent mode 0100755")
    candidate_stat = debug("candidateAgentStat", "stat /usr/bin/kata-agent")
    assert "Mode:  0755" in candidate_stat
    extracted = DIRECTORY / "image-agent-extracted"
    assert not extracted.exists()
    debug("verifyCopiedAgent", "dump /usr/bin/kata-agent " + str(extracted))
    assert (
        hashlib.sha256(extracted.read_bytes()).hexdigest()
        == build["binaries"]["kata-agent"]["sha256"]
    )
    check = subprocess.run(
        ["e2fsck", "-fn", loop], capture_output=True, text=True, check=False
    )
    report["filesystemCheck"] = {
        "exit": check.returncode,
        "output": check.stdout + check.stderr,
    }
    assert check.returncode == 0
finally:
    subprocess.run(["losetup", "--detach", loop], check=True)

text = original_configuration.read_text()
changed, count = re.subn(
    r'^image\s*=\s*".*"$', 'image = "' + str(image) + '"', text, flags=re.MULTILINE
)
assert count == 1
configuration = DIRECTORY / "configuration-qemu-pid-candidate.toml"
assert not configuration.exists()
configuration.write_text(changed)
binary_directory = DIRECTORY / "bin"
binary_directory.mkdir()
binary = binary_directory / "containerd-shim-nmt-pid-v2"
binary.symlink_to(build["binaries"]["containerd-shim-kata-v2"]["path"])
assert hashlib.sha256(original_image.read_bytes()).hexdigest() == original_sha
assert original_configuration.read_text() == text
report.update(
    {
        "status": "PREPARED_NOT_RUNTIME_VALIDATED",
        "image": str(image),
        "imageSha256": hashlib.sha256(image.read_bytes()).hexdigest(),
        "configuration": str(configuration),
        "configurationSha256": hashlib.sha256(configuration.read_bytes()).hexdigest(),
        "runtimeType": "io.containerd.nmt-pid.v2",
        "runtimeBinary": str(binary),
        "runtimeSha256": build["binaries"]["containerd-shim-kata-v2"]["sha256"],
        "originalFilesUnchanged": True,
        "loopDetached": not sysfs.exists(),
    }
)
(ROOT / "evidence/native-pid-candidate.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
