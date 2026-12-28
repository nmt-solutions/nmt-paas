"""Persist the explicit DNS/HTTPS deferral without touching a provider."""

import datetime
import json
import pathlib

root = pathlib.Path(__file__).resolve().parents[2]
evidence = root / "docs/poc/evidence/2026-11-16-actual-host"
matrix_path = evidence / "provider-access-matrix.json"
matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
entry = next(
    item for item in matrix["providers"] if item["provider"] == "Ingress / DNS / HTTPS"
)
now = datetime.datetime.now(datetime.UTC)
entry.update(
    {
        "status": "BLOCKED",
        "userDeferred": True,
        "userDeferredDate": now.date().isoformat(),
        "userDeferredAt": now.isoformat(),
        "missing": "Historical DNS-record GET403 retained as evidence. User explicitly chose to leave DNS/HTTPS blocked; no current permission or replacement-key request",
        "owner": "User deferred this integration. Agent makes no further DNS probes, permission/key requests or mutations until the user explicitly resumes it; unrelated authorized POCs may continue",
        "resumeRequirement": "Explicit DNS/HTTPS resume; a general continue instruction does not override this deferral",
    }
)
if "dns-https-deferral.json" not in entry["evidence"]:
    entry["evidence"].append("dns-https-deferral.json")
matrix_path.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")
record = {
    "recordedAt": now.isoformat(),
    "provider": "Ingress / DNS / HTTPS",
    "poc": "P15 component",
    "status": "BLOCKED",
    "userDeferred": True,
    "decision": "Leave DNS/HTTPS blocked for now",
    "scope": "DNS/HTTPS integration only; other POCs keep their existing statuses",
    "noFurtherDnsProbesOrPermissionRequests": True,
    "explicitResumeRequired": True,
    "credentialsChanged": False,
    "providerContacted": False,
}
(evidence / "dns-https-deferral.json").write_text(
    json.dumps(record, indent=2) + "\n", encoding="utf-8"
)
print(
    json.dumps(
        {"dnsHttpsStatus": "BLOCKED", "userDeferred": True, "providerContacted": False}
    )
)
