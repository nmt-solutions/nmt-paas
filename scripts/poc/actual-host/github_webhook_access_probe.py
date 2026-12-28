"""Read-only webhook capability check using the existing shared GitHub PAT."""

import argparse
import datetime
import json
import pathlib

import requests

parser = argparse.ArgumentParser()
parser.add_argument("--private-directory", type=pathlib.Path, required=True)
arguments = parser.parse_args()
references = json.loads(
    (arguments.private_directory / "provider-secret-refs.json").read_text(
        encoding="utf-8"
    )
)
token = (
    pathlib.Path(references["github-management-pat"]["file"])
    .read_text(encoding="utf-8")
    .strip()
)
headers = {
    "Authorization": "Bearer " + token,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
}
repository = requests.get(
    "https://api.github.com/repos/nmt-solutions/nmt-paas",
    headers=headers,
    timeout=(10, 25),
)
hooks = requests.get(
    "https://api.github.com/repos/nmt-solutions/nmt-paas/hooks",
    headers=headers,
    timeout=(10, 25),
    params={"per_page": 100},
)
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "scope": "Read-only existing PAT/repository-hook capability probe; no hook or repository mutation",
    "repositoryStatus": repository.status_code,
    "hooksReadStatus": hooks.status_code,
    "sharedPatPreserved": True,
    "webhookCreated": False,
}
if repository.status_code == 200:
    value = repository.json()
    report["repositoryId"] = value["id"]
    report["defaultBranch"] = value["default_branch"]
    report["repositoryPermissions"] = value.get("permissions", {})
if hooks.status_code == 200:
    report["existingHookCount"] = len(hooks.json())
report["advertisedScopes"] = [
    item.strip()
    for item in hooks.headers.get("X-OAuth-Scopes", "").split(",")
    if item.strip()
]
evidence = (
    pathlib.Path(__file__).resolve().parents[3]
    / "docs/poc/evidence/2026-11-16-actual-host"
)
(evidence / "github-webhook-access.json").write_text(
    json.dumps(report, indent=2) + "\n", encoding="utf-8"
)
print(json.dumps(report))
