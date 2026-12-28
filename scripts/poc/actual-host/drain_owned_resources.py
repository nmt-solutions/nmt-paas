"""Drain verified POC resources while retaining offline fixtures for follow-up."""

import json
import pathlib
import subprocess
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CTR, ROOT, command

assert (ROOT / "OWNED_BY_NMT_POC").is_file()
sanitization = json.loads((ROOT / "evidence/maas-sanitization.json").read_text())
assert sanitization["target"] == "dxhy4x"
assert sanitization.get("reuseAllowed") is False
assert (ROOT / "maas-lab/QUARANTINED_TARGET").is_file()
report = {
    "cases": {},
    "retainedOfflineFixtures": [
        "encrypted PostgreSQL volume/restore/WAL files and separately stored recovery keys",
        "encrypted backup objects for later R2 transport",
        "installed pinned runtime binaries and bounded image/build caches",
        "private stopped MAAS controller, quarantined target disk and controller SSH key",
    ],
    "unrelatedResourcesTouched": False,
}


def run(name, arguments, required=True):
    result = command(arguments)
    report["cases"][name] = result
    (ROOT / "evidence/cleanup.json").write_text(json.dumps(report, indent=2) + "\n")
    if required:
        assert result["exit"] == 0, name
    return result


tasks = run("ensureNoKataTasks", CTR + ["tasks", "list", "--quiet"])
assert not tasks["stdout"].strip(), (
    "A live task needs explicit fencing before storage cleanup"
)
containers = run("remainingContainers", CTR + ["containers", "list", "--quiet"])
for identifier in containers["stdout"].splitlines():
    assert identifier == "nmt-poc-spec-template", (
        "Unexpected metadata; inspect before deleting"
    )
    run("removeTemplate", CTR + ["containers", "delete", identifier])
for unit in [
    "nmt-poc-maas-target",
    "nmt-poc-maas-virtual-bmc",
    "nmt-poc-maas-controller-resume",
]:
    if command(["systemctl", "is-active", unit])["exit"] == 0:
        run("stop-" + unit, ["systemctl", "stop", unit])
run(
    "disablePocRuntime",
    ["systemctl", "disable", "--now", "nmt-poc-20261116-containerd"],
)
mounts = json.loads(
    subprocess.check_output(
        ["findmnt", "--json", "--list", "-o", "TARGET,SOURCE,FSTYPE,OPTIONS"], text=True
    )
)["filesystems"]
owned_mounts = []
for mount in mounts:
    target = mount["target"]
    if (
        target.startswith(str(ROOT) + "/")
        or target.startswith("/run/nmt-poc-20261116/")
        and str(ROOT) in mount.get("options", "")
    ):
        owned_mounts.append(target)
for target in sorted(owned_mounts, key=lambda value: value.count("/"), reverse=True):
    run("unmount-" + target, ["umount", "--", target])
for mapper in [
    "nmt-poc-pg-20261116",
    "nmt-poc-restore-20261116",
    "nmt-poc-archive-20261116",
]:
    result = run("inspect-" + mapper, ["cryptsetup", "status", mapper], required=False)
    if result["exit"] == 0:
        device = next(
            line.split(":", 1)[1].strip()
            for line in result["stdout"].splitlines()
            if line.strip().startswith("device:")
        )
        loops = json.loads(
            subprocess.check_output(["losetup", "--json", "--list"], text=True)
        )["loopdevices"]
        matching = next(item for item in loops if item["name"] == device)
        assert matching["back-file"].startswith(str(ROOT) + "/")
        run("close-" + mapper, ["cryptsetup", "close", mapper])
loops = json.loads(subprocess.check_output(["losetup", "--json", "--list"], text=True))[
    "loopdevices"
]
for loop in loops:
    if loop.get("back-file", "").startswith(str(ROOT) + "/"):
        run("detach-" + loop["name"], ["losetup", "--detach", loop["name"]])
run("removeLabFirewall", ["nft", "delete", "table", "inet", "nmt_maas_lab_20261116"])
for interface in ["nmaas-target", "nmaas-ctrl", "nmaasbr0"]:
    run("remove-" + interface, ["ip", "link", "delete", interface])
for name in ["virtual-bmc.token"]:
    path = ROOT / "secrets" / name
    assert not path.is_symlink()
    path.unlink()
screen = pathlib.Path("/tmp/nmt-poc-maas-target-screen.png")
if screen.exists():
    assert not screen.is_symlink()
    screen.unlink()
report["completed"] = True
report["apiUnavailableWhileLabStopped"] = True
(ROOT / "evidence/cleanup.json").write_text(json.dumps(report, indent=2) + "\n")
print(
    json.dumps(
        {"drained": True, "retainedOfflineFixtures": report["retainedOfflineFixtures"]}
    )
)
