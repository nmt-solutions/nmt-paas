import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

report = {
    "target": "dxhy4x",
    "scope": "isolated owned POC controller only",
    "config": {},
}
for name in ["disk_erase_with_quick_erase", "disk_erase_with_secure_erase"]:
    status, before = api("maas/?op=get_config&name=" + name)
    assert status == 200
    status, _result = api(
        "maas/?op=set_config", "POST", {"name": name, "value": "false"}
    )
    assert status == 200
    status, after = api("maas/?op=get_config&name=" + name)
    assert status == 200 and after is False
    report["config"][name] = {"before": before, "after": after}
status, machine = api("machines/dxhy4x/")
assert status == 200 and machine["status_name"] == "Ready" and machine["owner"] is None
status, allocated = api(
    "machines/?op=allocate",
    "POST",
    {
        "system_id": "dxhy4x",
        "comment": "Same owned virtual disk; configured full overwrite retest",
    },
)
assert status == 200 and allocated["system_id"] == "dxhy4x"
status, released = api(
    "machines/dxhy4x/?op=release",
    "POST",
    {
        "erase": "true",
        "comment": "Full overwrite after verifying both controller erase-mode flags false",
    },
)
report["releaseHttpStatus"] = status
report["releaseStatus"] = (
    released.get("status_name") if isinstance(released, dict) else released
)
(ROOT / "evidence/maas-configured-full-erase.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
assert status == 200
print(json.dumps(report))
