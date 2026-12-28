"""Prove candidate cleanup and the unchanged installed Kata boot artifacts."""

import datetime
import hashlib
import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
DIRECTORY = ROOT / "pid-candidate-20261117"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
candidate = json.loads((ROOT / "evidence/native-pid-candidate.json").read_text())
build = json.loads((ROOT / "evidence/native-pid-build.json").read_text())
assert build["status"] == "BUILT_NOT_RUNTIME_VALIDATED"
original_image = pathlib.Path("/opt/kata/share/kata-containers/kata-containers.img")
assert (
    hashlib.sha256(original_image.read_bytes()).hexdigest()
    == candidate["originalImageSha256"]
)
for field in ["image", "configuration"]:
    assert (
        hashlib.sha256(pathlib.Path(candidate[field]).read_bytes()).hexdigest()
        == candidate[field + "Sha256"]
    )
for entry in build["binaries"].values():
    assert (
        hashlib.sha256(pathlib.Path(entry["path"]).read_bytes()).hexdigest()
        == entry["sha256"]
    )
original_configuration = pathlib.Path(
    "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
)
text = pathlib.Path(candidate["configuration"]).read_text()
restored = text.replace(
    'image = "' + candidate["image"] + '"', 'image = "' + str(original_image) + '"'
)
assert restored == original_configuration.read_text()
units = {}
for unit in [
    "nmt-poc-pid-build-20261117.service",
    "nmt-poc-20261116-containerd.service",
]:
    result = subprocess.run(
        ["systemctl", "show", unit, "--property=LoadState,ActiveState,SubState,Result"],
        capture_output=True,
        text=True,
        check=True,
    )
    assert "ActiveState=inactive" in result.stdout
    units[unit] = result.stdout
loops = []
for path in pathlib.Path("/sys/class/block").glob("loop*/loop/backing_file"):
    if str(DIRECTORY) in path.read_text():
        loops.append(path.parent.parent.name)
assert not loops
mounts = [
    line.split()[4]
    for line in pathlib.Path("/proc/self/mountinfo").read_text().splitlines()
    if line.split()[4].startswith(str(ROOT / "pid-retest") + "/")
]
assert not mounts
assert not pathlib.Path("/run/nmt-poc-20261116/containerd.sock").exists()
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "units": units,
    "candidateLoopDevices": loops,
    "pidRetestImageMounts": mounts,
    "runtimeSocketRemoved": True,
    "installedImageSha256": candidate["originalImageSha256"],
    "installedConfigurationSha256": hashlib.sha256(
        original_configuration.read_bytes()
    ).hexdigest(),
    "installedBootArtifactsUnchanged": True,
    "candidateArtifactsStillMatch": True,
    "candidateActivated": False,
    "fullFeatureParityValidated": False,
    "candidateBuild": {
        "toolchain": "1.97.0",
        "releaseLto": False,
        "releaseDebug": 0,
        "agentFeatures": ["seccomp"],
        "sourceCommit": build["sourceCommit"],
        "buildScriptSha256": hashlib.sha256(
            (DIRECTORY / "build.py").read_bytes()
        ).hexdigest(),
    },
    "retained": "Offline candidate source/toolchain/cache, image/config and hashed binaries; no installed runtime/catalog change",
}
(ROOT / "evidence/native-pid-candidate-audit.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
