import json
import subprocess
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

identifier = (ROOT / "maas-lab/target-system-id").read_text().strip()
status, machine = api(f"machines/{identifier}/")
assert status == 200 and machine["hostname"] == "nmt-poc-maas-target"
report = {
    "target": {
        key: machine.get(key)
        for key in [
            "system_id",
            "hostname",
            "status_name",
            "status_message",
            "power_state",
            "cpu_count",
            "memory",
            "ip_addresses",
            "commissioning_status_name",
            "testing_status_name",
        ]
    }
}
status, events = api("events/?op=query&hostname=nmt-poc-maas-target&limit=10")
report["events"] = [
    {key: event.get(key) for key in ["created", "type", "description"]}
    for event in (events.get("events", []) if isinstance(events, dict) else [])
]
report["eventsHttpStatus"] = status
status, resource = api("boot-resources/5/")
report["imageStatus"] = {"httpStatus": status, "sets": resource.get("sets")}
report["targetUnit"] = subprocess.run(
    [
        "systemctl",
        "show",
        "nmt-poc-maas-target",
        "-p",
        "ActiveState",
        "-p",
        "MemoryCurrent",
        "-p",
        "Result",
    ],
    capture_output=True,
    text=True,
    check=False,
).stdout
report["serialTail"] = (ROOT / "maas-lab/target-serial.log").read_text(
    errors="replace"
)[-2500:]
(ROOT / "evidence/maas-progress.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
