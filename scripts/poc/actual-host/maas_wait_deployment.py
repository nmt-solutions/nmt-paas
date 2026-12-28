import json
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

identifier = (ROOT / "maas-lab/target-system-id").read_text().strip()
assert identifier == "dxhy4x"
report_path = ROOT / "evidence/maas-lifecycle.json"
report = json.loads(report_path.read_text())
previous = None
for attempt in range(450):
    status, machine = api(f"machines/{identifier}/")
    assert status == 200
    current = machine["status_name"]
    if current != previous:
        print(json.dumps({"target": identifier, "status": current}), flush=True)
        previous = current
    if current == "Deployed" or current.startswith("Failed"):
        break
    time.sleep(2)
report["deploymentFinalStatus"] = current
report["targetAddresses"] = machine["ip_addresses"]
report["deploymentStatusMessage"] = machine["status_message"]
report_path.write_text(json.dumps(report, indent=2) + "\n")
assert current == "Deployed", current
print(
    json.dumps(
        {"deployed": True, "target": identifier, "addresses": machine["ip_addresses"]}
    )
)
