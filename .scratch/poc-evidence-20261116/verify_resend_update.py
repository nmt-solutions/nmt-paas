"""Read-only proof of evidence integrity and the narrow P17 issue update."""

import hashlib
import json
import pathlib
import subprocess

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
manifest = json.loads((evidence / "sha256-manifest.json").read_text(encoding="utf-8"))
for name, expected in manifest.items():
    assert hashlib.sha256((evidence / name).read_bytes()).hexdigest() == expected
response = subprocess.run(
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
issue = json.loads(response.stdout)
assert issue["state"] == "OPEN"
expected = issue["body"].replace(
    "- [ ] **P17 — Resend sender and delivery feasibility**",
    "- [x] **P17 — Resend sender and delivery feasibility**",
)
prepared = (pathlib.Path(__file__).parent / "issue-27-resend-body.md").read_text(
    encoding="utf-8"
)
assert " ".join(expected.split()) == " ".join(prepared.split())
status = json.loads((evidence / "poc-status.json").read_text(encoding="utf-8"))
assert status["coreAcceptancePassed"] is False and status["issue27MustRemainOpen"]
assert next(case for case in status["cases"] if case["id"] == "P17")["status"] == "PASS"
matrix = json.loads(
    (evidence / "provider-access-matrix.json").read_text(encoding="utf-8")
)
assert next(item for item in matrix["providers"] if item["provider"] == "GHCR")[
    "userDeferred"
]
print(
    json.dumps(
        {
            "manifestVerified": len(manifest),
            "issue27RemainsOpen": True,
            "p17Status": "PASS",
            "onlyIssueBodyChange": "P17 checkbox",
        }
    )
)
