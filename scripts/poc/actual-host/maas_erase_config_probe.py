import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

report = {}
for name in [
    "disk_erase_with_quick_erase",
    "disk_erase_with_secure_erase",
    "enable_disk_erasing_on_release",
]:
    status, value = api("maas/?op=get_config&name=" + name)
    report[name] = {"httpStatus": status, "value": value}
(ROOT / "evidence/maas-erase-config.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
