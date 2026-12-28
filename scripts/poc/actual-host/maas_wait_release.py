import json
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

previous = None
for attempt in range(450):
    status, machine = api("machines/dxhy4x/")
    assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
    current = machine["status_name"]
    if current != previous:
        print(json.dumps({"releaseStatus": current}), flush=True)
        previous = current
    if current == "Ready" or current.startswith("Failed"):
        break
    time.sleep(2)
path = ROOT / "evidence/maas-lifecycle.json"
report = json.loads(path.read_text())
report["releasedFinalStatus"] = current
report["releasedOwner"] = machine["owner"]
report["releasedPowerState"] = machine["power_state"]
path.write_text(json.dumps(report, indent=2) + "\n")
assert current == "Ready" and machine["owner"] is None
print(json.dumps({"released": True, "ownerCleared": True, "status": current}))
