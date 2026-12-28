import hashlib
import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "docs/poc/evidence/2026-11-16-actual-host"
catalog = json.loads(
    (ROOT / "docs/config/platform-defaults.v1.json").read_text(encoding="utf-8")
)
original = json.loads(
    subprocess.check_output(
        ["git", "show", "HEAD:docs/config/platform-defaults.v1.json"],
        cwd=ROOT,
        text=True,
    )
)
for field in [
    "catalogVersion",
    "computeProfiles",
    "buildProfiles",
    "plans",
    "postgresqlCatalog",
    "admissionDefaults",
    "executionDefaults",
]:
    assert catalog[field] == original[field], field
assert catalog["runtime"]["hostTarget"] == "ubuntu-26.04-lts-x86_64-linux-kvm-cgroup-v2"
pin = catalog["runtime"]["hostBaseline"]
assert pin["osVersion"] == "26.04.1" and pin["kernelRelease"] == "7.0.0-43-generic"
assert pin["pocStatus"] == "PASS" and pin["revision"] == "2026-11-16.1"
status = json.loads((EVIDENCE / "poc-status.json").read_text(encoding="utf-8"))
assert next(case for case in status["cases"] if case["id"] == "P01")["status"] == "PASS"
assert (
    status["coreAcceptancePassed"] is False and status["issue27MustRemainOpen"] is True
)
capacity = json.loads((EVIDENCE / "capacity-matrix.json").read_text(encoding="utf-8"))
assert capacity["hostBaseline"] == pin
assert len(capacity["profiles"]) == 47
assert all(not entry["activationAllowed"] for entry in capacity["profiles"])
old_manifest = json.loads(
    (EVIDENCE / "sha256-manifest.json").read_text(encoding="utf-8")
)
new_manifest = {
    name: hashlib.sha256((EVIDENCE / name).read_bytes()).hexdigest()
    for name in old_manifest
}
changed = {name for name in old_manifest if old_manifest[name] != new_manifest[name]}
assert changed == {"capacity-matrix.json", "poc-status.json"}, changed
(EVIDENCE / "sha256-manifest.json").write_text(
    json.dumps(new_manifest, indent=2) + "\n", encoding="utf-8"
)
print(
    json.dumps(
        {
            "poc01": "PASS",
            "hostBaselineRevision": pin["revision"],
            "otherEvidenceFilesUnchanged": len(old_manifest) - len(changed),
            "numericCatalogUnchanged": True,
            "activatedProfiles": 0,
            "aggregateGateOpen": True,
        }
    )
)
