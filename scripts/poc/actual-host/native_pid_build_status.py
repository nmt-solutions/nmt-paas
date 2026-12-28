"""Read bounded compiler progress without dumping a toolchain log."""

import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
DIRECTORY = ROOT / "pid-candidate-20261117"
assert (DIRECTORY / "OWNED_BY_NMT_POC").is_file()
report = json.loads((ROOT / "evidence/native-pid-build.json").read_text())
step = report.get("currentStep", "")
assert step.replace("-", "").isalnum()
log = DIRECTORY / (step + ".log")
unit = subprocess.run(
    [
        "systemctl",
        "show",
        "nmt-poc-pid-build-20261117.service",
        "--property=ActiveState,SubState,MemoryCurrent,TasksCurrent,Result",
    ],
    capture_output=True,
    text=True,
    check=True,
)
print(
    json.dumps(
        {
            "status": report["status"],
            "currentStep": step,
            "finishedSteps": {
                name: entry["exit"] for name, entry in report["steps"].items()
            },
            "error": report.get("error"),
            "recentProgress": log.read_text(errors="replace").splitlines()[-8:]
            if log.exists()
            else [],
            "unit": unit.stdout,
        }
    )
)
