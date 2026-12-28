import json
import subprocess
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

identifier = "dxhy4x"
status, machine = api(f"machines/{identifier}/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
assert machine["status_name"] == "Deployed" and machine["owner"] == "pocadmin"
assert machine["ip_addresses"] == ["172.31.244.11"]
report = json.loads((ROOT / "evidence/maas-lifecycle.json").read_text())
ssh = [
    "ssh",
    "-i",
    str(ROOT / "secrets/maas-lab-ssh"),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UserKnownHostsFile=" + str(ROOT / "maas-lab/target_known_hosts"),
    "ubuntu@172.31.244.11",
    "sudo python3 -",
]
# This agent-driven probe does not claim that the earlier cloud-config
# succeeded or that a production node-manager enrollment exists.
program = """
import json
import os
import pathlib

marker = pathlib.Path("/var/lib/nmt-poc-node-bootstrap.json")
marker.write_text(json.dumps({"systemId": "dxhy4x", "kind": "agent-driven POC bootstrap"}))
canary = pathlib.Path("/var/lib/nmt-poc-sanitization-canary")
with canary.open("wb") as stream:
    stream.write(b"NMT_POC_DISPOSABLE_DISK_CANARY_20261116" * 32768)
    stream.flush()
    os.fsync(stream.fileno())
print(json.dumps({"bootstrapMarker": json.loads(marker.read_text()), "canaryBytes": canary.stat().st_size}))
"""
result = subprocess.run(
    ssh, input=program, check=False, capture_output=True, text=True, timeout=30
)
report["agentBootstrap"] = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr[-1000:],
}
assert result.returncode == 0
status, inventory = api("machines/")
assert status == 200 and len(inventory) == 1 and inventory[0]["system_id"] == identifier
status, response = api(
    f"machines/{identifier}/?op=release",
    "POST",
    {
        "erase": "true",
        "quick_erase": "false",
        "secure_erase": "false",
        "comment": "Wipe only the one NMT POC virtual target",
    },
)
report["releaseHttpStatus"] = status
report["releaseStatus"] = (
    response.get("status_name") if isinstance(response, dict) else response
)
report["sanitizationScope"] = (
    "MAAS full overwrite of this disposable VM's logical disk; no physical-media sanitization claim"
)
(ROOT / "evidence/maas-lifecycle.json").write_text(json.dumps(report, indent=2) + "\n")
assert status == 200
print(
    json.dumps(
        {
            "releaseHttpStatus": status,
            "releaseStatus": report["releaseStatus"],
            "target": identifier,
        }
    )
)
