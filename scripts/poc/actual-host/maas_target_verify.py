import json
import subprocess
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

status, machine = api("machines/dxhy4x/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
assert machine["ip_addresses"] == ["172.31.244.11"]
options = [
    "-i",
    str(ROOT / "secrets/maas-lab-ssh"),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "UserKnownHostsFile=" + str(ROOT / "maas-lab/target_known_hosts"),
    "-o",
    "ConnectTimeout=5",
]
ssh = ["ssh", *options, "ubuntu@172.31.244.11"]
report = {"targetSystemId": "dxhy4x", "maasStatus": machine["status_name"], "cases": {}}
for name, command in [
    ("os", "cat /etc/os-release"),
    ("kernel", "uname -r"),
    ("cloudInit", "sudo cloud-init status --format json"),
    ("bootstrapMarker", "sudo cat /var/lib/nmt-poc-node-bootstrap.json"),
    ("nestedKvm", "sudo test -r /dev/kvm"),
]:
    result = subprocess.run(
        ssh + [command], check=False, capture_output=True, text=True, timeout=30
    )
    output = result.stdout[-2500:]
    if name == "cloudInit":
        value = json.loads(result.stdout)
        errors = {
            key: item.get("errors", [])
            for key, item in value.items()
            if isinstance(item, dict) and item.get("errors")
        }
        output = json.dumps(
            {
                "status": value.get("status"),
                "errors": value.get("errors"),
                "stageErrors": errors,
            }
        )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": output,
        "stderr": result.stderr[-1000:],
    }
start = json.loads((ROOT / "maas-lab/deployment-start.json").read_text())
current = json.loads((ROOT / "evidence/maas-lifecycle.json").read_text())
(ROOT / "evidence/maas-lifecycle.json").write_text(
    json.dumps({**start, **current, "verifiedTarget": report}, indent=2) + "\n"
)
(ROOT / "evidence/maas-target-verification.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
