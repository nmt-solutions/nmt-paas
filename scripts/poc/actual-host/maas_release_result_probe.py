import json
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api

report = {}
status, description = api("describe/")
report["describeHttpStatus"] = status
if status == 200:
    routes = []
    for resource in description["resources"]:
        handler = resource.get("auth")
        if handler and "result" in handler["path"]:
            routes.append({"name": handler["name"], "path": handler["path"]})
    report["resultRoutes"] = routes
status, result = api("nodes/dxhy4x/results/current-release/")
report["releaseResultHttpStatus"] = status
if isinstance(result, dict):
    report["releaseResult"] = {
        key: result.get(key)
        for key in [
            "id",
            "status",
            "status_name",
            "result_type",
            "result_type_name",
            "started",
            "ended",
        ]
    }
    report["scriptResults"] = [
        {
            key: item.get(key)
            for key in [
                "id",
                "name",
                "status",
                "status_name",
                "parameters",
                "started",
                "ended",
            ]
        }
        for item in result.get("results", [])
    ]
else:
    report["releaseResult"] = str(result)[:300]
(ROOT / "evidence/maas-release-result-probe.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
