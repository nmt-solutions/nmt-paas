"""Read-only owned-domain visibility probe with the existing Cloudflare key."""

import argparse
import datetime
import json
import pathlib

import requests
from dns_poc_gate import require_dns_poc_enabled

parser = argparse.ArgumentParser()
parser.add_argument("--private-directory", type=pathlib.Path, required=True)
arguments = parser.parse_args()
require_dns_poc_enabled()
private = arguments.private_directory
references = json.loads(
    (private / "provider-secret-refs.json").read_text(encoding="utf-8")
)
settings = json.loads((private / "provider-settings.json").read_text(encoding="utf-8"))
token = (
    pathlib.Path(references["r2-settings-api-token"]["file"])
    .read_text(encoding="utf-8")
    .strip()
)
domain = settings["resendFrom"].rsplit("@", 1)[1]
response = requests.get(
    "https://api.cloudflare.com/client/v4/zones",
    headers={"Authorization": "Bearer " + token},
    params={"name": domain, "account.id": settings["r2AccountId"], "per_page": 50},
    timeout=(10, 25),
)
content = response.json()
matching = content.get("result", []) if response.status_code == 200 else []
tunnels = requests.get(
    "https://api.cloudflare.com/client/v4/accounts/"
    + settings["r2AccountId"]
    + "/cfd_tunnel",
    headers={"Authorization": "Bearer " + token},
    params={"is_deleted": "false", "per_page": 50},
    timeout=(10, 25),
)
report = {
    "checkedAt": datetime.datetime.now(datetime.UTC).isoformat(),
    "scope": "Existing saved Cloudflare key; exact supplied sender-domain/account filter; GET only",
    "httpStatus": response.status_code,
    "domain": domain,
    "matchingVisibleZoneCount": len(matching),
    "apiSuccess": content.get("success", False),
    "tunnelReadStatus": tunnels.status_code,
    "errorCodes": [item.get("code") for item in content.get("errors", [])],
    "dnsWriteTested": False,
    "dnsChanged": False,
    "workersAccessUsed": False,
    "qualification": "No visible zone or an authorization error does not prove the domain is absent. Temporary trycloudflare callbacks do not establish owned-domain DNS/HTTPS control.",
}
evidence = (
    pathlib.Path(__file__).resolve().parents[3]
    / "docs/poc/evidence/2026-11-16-actual-host"
)
(evidence / "ingress-zone-access.json").write_text(
    json.dumps(report, indent=2) + "\n", encoding="utf-8"
)
print(json.dumps(report))
