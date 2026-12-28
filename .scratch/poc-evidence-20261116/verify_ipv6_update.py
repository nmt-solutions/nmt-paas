"""Read-only manifest and narrowly scoped issue-body verification."""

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
        "body,state",
    ],
    capture_output=True,
    text=True,
    encoding="utf-8",
    check=True,
)
issue = json.loads(result.stdout)
assert issue["state"] == "OPEN"
expected = issue["body"].replace(
    "- [ ] **P04 — Network and administrative separation**",
    "- [x] **P04 — Network and administrative separation**",
)
prepared = (pathlib.Path(__file__).parent / "issue-27-ipv6-body.md").read_text(
    encoding="utf-8"
)
assert " ".join(prepared.split()) == " ".join(expected.split())
status = json.loads((evidence / "poc-status.json").read_text())
assert status["coreAcceptancePassed"] is False
assert status["issue27MustRemainOpen"] is True
assert next(case for case in status["cases"] if case["id"] == "P04")["status"] == "PASS"
print(
    json.dumps(
        {
            "manifestVerified": len(manifest),
            "onlyIssueBodyChange": "P04 checkbox",
            "issue27RemainsOpen": True,
        }
    )
)
