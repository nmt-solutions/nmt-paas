"""Validate the PID differential before recording a bounded candidate result."""

import hashlib
import json
import pathlib

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"


def read(name):
    return json.loads((evidence / name).read_text(encoding="utf-8"))


baseline = read("native-pid-baseline.json")
control = read("native-pid-control.json")
guard = read("native-pid-guest-guard-attempt.json")
passing = [
    read("native-pid-candidate-pass-1.json"),
    read("native-pid-candidate-pass-2.json"),
]
build = read("native-pid-build.json")
candidate = read("native-pid-candidate.json")
audit = read("native-pid-candidate-audit.json")
cleanup = read("native-pid-post-cleanup.json")

for case in [baseline, control]:
    assert case["status"] == "FAIL" and all(case["cleanup"].values())
    probe = json.loads(case["cases"]["nativePidBoundary"]["stdout"])
    assert probe["before"]["pidsMax"] == "max"
    assert probe["spawned"] == 150 and probe["denied"] == 0
    assert "pids" in probe["before"]["controllers"].split()
assert guard["status"] == "FAIL" and all(guard["cleanup"].values())
assert "EPERM" in guard["cases"]["nativePidBoundary"]["stderr"]
assert build["status"] == "BUILT_NOT_RUNTIME_VALIDATED"
assert build["sourceCommit"] == "03cf2ec06a5d302f23af811744f6bcea49988bfb"
assert len(build["sourceChanges"]) == 2
assert all(step["exit"] == 0 for step in build["steps"].values())
assert (
    build["patchSha256"]
    == hashlib.sha256(
        (evidence / "native-pid-candidate.patch").read_bytes()
    ).hexdigest()
)
assert candidate["patchSha256"] == build["patchSha256"]
assert (
    candidate["runtimeSha256"] == build["binaries"]["containerd-shim-kata-v2"]["sha256"]
)
assert candidate["originalFilesUnchanged"] and candidate["loopDetached"]
boot_ids = set()
for case in passing:
    assert case["status"] == "PASS"
    assert case["candidateRuntime"] and not case["trustedGuestGuard"]
    assert all(case["cleanup"].values())
    probe = json.loads(case["cases"]["nativePidBoundary"]["stdout"])
    assert probe["before"]["pidsMax"] == "128"
    assert probe["during"]["pidsPeak"] == "128"
    assert probe["spawned"] == 121 and probe["denied"] == 29
    assert probe["limitOverrideDenied"] and probe["remountDenied"]
    assert "permission denied" in probe["remountError"]
    assert probe["before"]["cpuMax"] == "50000 100000"
    assert probe["before"]["memoryMax"] == "256000000"
    assert not probe["errors"]
    boot_ids.add(probe["before"]["bootId"])
assert len(boot_ids) == 2
assert passing[1]["mixedUsers"]
assert set(
    json.loads(passing[1]["cases"]["nativePidBoundary"]["stdout"])["observedUsers"]
) == {0, 1000}
assert cleanup["vmmProcessCounts"] == {"owned": 0, "other": 0}
assert not cleanup["runtimeSocketExists"]
assert (
    audit["installedBootArtifactsUnchanged"] and audit["candidateArtifactsStillMatch"]
)
assert not audit["candidateActivated"] and not audit["fullFeatureParityValidated"]
assert not audit["candidateLoopDevices"] and not audit["pidRetestImageMounts"]
assert all("ActiveState=inactive" in unit for unit in audit["units"].values())
assert (
    audit["candidateBuild"]["buildScriptSha256"]
    == hashlib.sha256(
        (root / "scripts/poc/actual-host/native_pid_build.py").read_bytes()
    ).hexdigest()
)

assessment = {
    "assessedAt": audit["checkedAt"],
    "scope": "Native per-execution PID propagation differential in real fresh Kata VMs",
    "selectedUnpatchedRuntimePidStatus": "FAIL",
    "candidatePidPrimitiveStatus": "PASS",
    "p03Status": "FAIL",
    "coreAcceptancePassed": False,
    "candidateActivated": False,
    "cause": "The pinned runtime clears resources.pids and the guest protocol conversion inverts has_Pids",
    "sourceCommit": build["sourceCommit"],
    "patchSha256": build["patchSha256"],
    "runtimeSha256": candidate["runtimeSha256"],
    "agentSha256": build["binaries"]["kata-agent"]["sha256"],
    "candidateImageSha256": candidate["imageSha256"],
    "passingFreshVmRuns": len(boot_ids),
    "observedPeakTasks": 128,
    "childLaunchesPerRun": {"attempted": 150, "spawned": 121, "deniedEagain": 29},
    "mixedRealUids": [0, 1000],
    "tamperDenials": ["pids.max override", "cgroup remount"],
    "installedArtifactsUnchanged": True,
    "allFixturesDrained": True,
    "remaining": [
        "Validate candidate feature/build parity and all app/task/build/PostgreSQL paths",
        "Repeat required resource/isolation/recovery acceptance before pinning a supported runtime revision",
        "Resolve independent usable-storage and quota failures; no runtime/catalog activation yet",
    ],
    "humanHardwareActionRequired": False,
}
(evidence / "native-pid-assessment.json").write_text(
    json.dumps(assessment, indent=2) + "\n", encoding="utf-8"
)
print(
    json.dumps({"candidatePidStatus": "PASS", "freshVmRuns": 2, "p03StillGated": True})
)
