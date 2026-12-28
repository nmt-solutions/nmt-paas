import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api, token

path = ROOT / "evidence/maas-sanitization.json"
report = json.loads(path.read_text())
assert report["target"] == "dxhy4x" and report["syntheticCanaryPresent"]
status, machine = api("machines/dxhy4x/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
assert machine["status_name"] in ["Ready", "Broken"] and machine["owner"] is None
if machine["status_name"] == "Ready":
    status, result = api(
        "machines/dxhy4x/?op=mark_broken",
        "POST",
        {
            "comment": "QUARANTINED: NMT POC canary survived reported erase; do not allocate or reuse this disk"
        },
    )
    report["markBrokenHttpStatus"] = status
    report["markBrokenResult"] = (
        result.get("status_name") if isinstance(result, dict) else result
    )
    path.write_text(json.dumps(report, indent=2) + "\n")
    assert status in [200, 204, 403], json.dumps({"status": status, "result": result})
status, machine = api("machines/dxhy4x/")
assert status == 200
report["quarantinedState"] = machine["status_name"]
report["reuseAllowed"] = False
marker = ROOT / "maas-lab/QUARANTINED_TARGET"
marker.write_text(
    json.dumps(
        {
            "systemId": "dxhy4x",
            "reason": "Synthetic canary survived reported erase",
            "diskSha256": report["logicalDiskSha256"],
        }
    )
    + "\n"
)
report["localQuarantineMarker"] = str(marker)
status, keys = api("account/prefs/sshkeys/")
assert status == 200
owned_key = (ROOT / "secrets/maas-lab-ssh.pub").read_text().split()[:2]
removed = []
for key in keys:
    if key["key"].split()[:2] == owned_key:
        code, _result = api(f"account/prefs/sshkeys/{key['id']}/", "DELETE")
        if code == 204:
            removed.append(key["id"])
        else:
            report["sshKeyDeletionDeniedHttpStatus"] = code
report["revokedTargetSshKeyIds"] = removed
status, _result = api(
    "account/?op=delete_authorisation_token", "POST", {"token_key": token}
)
code, _result = api("machines/")
report["revokeApiTokenHttpStatus"] = status
report["revokedTokenMachineReadHttpStatus"] = code
report["apiTokenRevocationProved"] = status in [200, 204] and code in [401, 403]
if report["apiTokenRevocationProved"]:
    (ROOT / "secrets/maas-lab.apikey").unlink()
path.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
