import base64
import json
import sys
import uuid

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

identifier = (ROOT / "maas-lab/target-system-id").read_text().strip()
assert identifier == "dxhy4x", (
    "This run is authorized for the one owned disposable target only"
)
status, machine = api(f"machines/{identifier}/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
assert machine["status_name"] in ["Ready", "Allocated"]
request_id = "nmt-poc-" + uuid.uuid4().hex
report = {
    "requestId": request_id,
    "targetSystemId": identifier,
    "allowedSystemIds": [identifier],
    "controllerReleaseDenied": True,
    "maximumNodes": 1,
    "additionalSpendPaise": 0,
}
report_path = ROOT / "evidence/maas-lifecycle.json"
report_path.write_text(json.dumps(report, indent=2) + "\n")
if machine["status_name"] == "Ready":
    status, allocation = api(
        "machines/?op=allocate",
        "POST",
        {
            "system_id": identifier,
            "agent_name": request_id,
            "comment": "NMT POC owned disposable target",
        },
    )
    assert status == 200
    # Fault injection discards the actual successful response at the adapter
    # boundary. Recovery reads inventory instead of allocating another machine.
    del allocation
else:
    report["recoveredAfterCollectorFieldError"] = True
    report["qualification"] = (
        "Initial collector expected agent_name in the machine response; API2.0 does not serialize it. Recovered the already allocated exact allowed ID and owner; issued no second allocation. Original request UUID was not persisted by that attempt."
    )
report["injectedLostAllocationResponse"] = True
status, reconciled = api(f"machines/{identifier}/")
assert status == 200 and reconciled["status_name"] == "Allocated"
assert reconciled["owner"] == "pocadmin"
status, inventory = api("machines/")
assert status == 200 and len(inventory) == 1 and inventory[0]["system_id"] == identifier
report["allocationCalls"] = 1
report["reconciledAllocatedMachines"] = len(inventory)
report["correlation"] = (
    "exact authorized system ID, sole inventory machine, Allocated state and expected owner"
)
marker = json.dumps(
    {
        "requestId": request_id,
        "systemId": identifier,
        "kind": "POC bootstrap; production enrollment not implemented",
    }
)
userdata = (
    "#cloud-config\nwrite_files:\n  - path: /var/lib/nmt-poc-node-bootstrap.json\n    permissions: '0644'\n    content: |\n      "
    + marker
    + "\n"
)
status, deployed = api(
    f"machines/{identifier}/?op=deploy",
    "POST",
    {
        "distro_series": "noble",
        "user_data": base64.b64encode(userdata.encode()).decode(),
        "agent_name": request_id,
        "comment": "NMT POC disposable VM only",
    },
)
report["deployHttpStatus"] = status
report["deployStatus"] = (
    deployed.get("status_name") if isinstance(deployed, dict) else deployed
)
(ROOT / "evidence/maas-lifecycle.json").write_text(json.dumps(report, indent=2) + "\n")
assert status == 200
print(json.dumps(report))
