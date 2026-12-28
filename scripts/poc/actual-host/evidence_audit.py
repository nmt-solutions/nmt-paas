"""Check staged evidence without revealing credential values or private settings."""

import argparse
import ast
import hashlib
import json
import pathlib

parser = argparse.ArgumentParser()
parser.add_argument("--credential-file", action="append", default=[])
arguments = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[3]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
sources = root / "scripts/poc/actual-host"
credentials = [
    pathlib.Path(value).read_bytes().strip() for value in arguments.credential_file
]
assert all(credentials)
# Very short strings occur naturally in metrics/source and cannot reliably
# identify a credential leak by substring. Do not claim those scans passed.
searchable_credentials = [value for value in credentials if len(value) >= 8]
findings = []
files = [
    *evidence.glob("*"),
    *sources.glob("*"),
    root / "docs/poc/actual-host-poc-results-2026-11-16.md",
    *(root / ".scratch/poc-evidence-20261116").glob("*.md"),
]
for path in files:
    if not path.is_file():
        continue
    content = path.read_bytes()
    if any(value in content for value in searchable_credentials):
        findings.append(
            {
                "file": str(path.relative_to(root)),
                "kind": "received credential value present",
            }
        )
    if path.suffix == ".json":
        json.loads(content)
    if path.suffix == ".py":
        ast.parse(content)
status = json.loads((evidence / "poc-status.json").read_text())
for case in status["cases"]:
    for relative in case["evidence"]:
        if not (evidence / relative).is_file():
            findings.append(
                {"poc": case["id"], "kind": "missing evidence", "path": relative}
            )
assert not findings, json.dumps(findings)
manifest = {
    path.name: hashlib.sha256(path.read_bytes()).hexdigest()
    for path in sorted(evidence.iterdir())
    if path.is_file() and path.name != "sha256-manifest.json"
}
(evidence / "sha256-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
print(
    json.dumps(
        {
            "filesChecked": len(files),
            "receivedCredentialValuesChecked": len(searchable_credentials),
            "shortValuesExcludedFromUnreliableSubstringScan": len(credentials)
            - len(searchable_credentials),
            "findings": findings,
            "manifestEntries": len(manifest),
        }
    )
)
