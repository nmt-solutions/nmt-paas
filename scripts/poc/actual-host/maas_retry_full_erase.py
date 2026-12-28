import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

diagnosis = json.loads((ROOT / "evidence/maas-wipe-diagnosis.json").read_text())
assert diagnosis["syntheticCanaryPresent"]
status, machine = api("machines/dxhy4x/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
assert machine["status_name"] == "Ready" and machine["owner"] is None
status, allocation = api(
    "machines/?op=allocate",
    "POST",
    {
        "system_id": "dxhy4x",
        "comment": "Explicit second erase test of same owned VM; no additional machine",
    },
)
assert status == 200 and allocation["system_id"] == "dxhy4x"
# Omit optional flags completely. The previous request carried textual false
# values, whose actual release-script interpretation must be verified.
status, result = api(
    "machines/dxhy4x/?op=release",
    "POST",
    {
        "erase": "true",
        "comment": "NMT POC full erase retry with quick/secure flags omitted",
    },
)
report = {
    "firstWipeCanarySurvived": True,
    "retryTarget": "dxhy4x",
    "additionalMachines": 0,
    "releaseParameters": {"erase": "true"},
    "releaseHttpStatus": status,
    "releaseStatus": result.get("status_name") if isinstance(result, dict) else result,
}
(ROOT / "evidence/maas-full-erase-retry.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
assert status == 200
print(json.dumps(report))
