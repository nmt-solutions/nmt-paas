"""Read-only integrity checks before publishing the R2 status update."""

import hashlib
import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
manifest = json.loads((evidence / "sha256-manifest.json").read_text())
for name, expected in manifest.items():
    assert hashlib.sha256((evidence / name).read_bytes()).hexdigest() == expected

result = subprocess.run(
    [
        "gh",
        "issue",
        "view",
        "27",
        "--repo",
        "nmt-solutions/nmt-paas",
        "--json",
        "body",
    ],
    capture_output=True,
    text=True,
    encoding="utf-8",
    check=True,
)
body = json.loads(result.stdout)["body"]
expected = body.replace(
    "- [ ] **P10 — Private R2 protocol and key custody**",
    "- [x] **P10 — Private R2 protocol and key custody**",
)
prepared = (pathlib.Path(__file__).parent / "issue-27-r2-body.md").read_text(
    encoding="utf-8"
)
assert " ".join(prepared.split()) == " ".join(expected.split())
status = json.loads((evidence / "poc-status.json").read_text())
assert status["coreAcceptancePassed"] is False
assert status["issue27MustRemainOpen"] is True
assert next(case for case in status["cases"] if case["id"] == "P10")["status"] == "PASS"
print(json.dumps({"manifestVerified": len(manifest), "onlyP10CheckboxChanged": True}))
