import json
import pathlib
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CTR, ROOT, command

assert (ROOT / "OWNED_BY_NMT_POC").is_file()
report = {"scope": str(ROOT), "cases": {}}
for name, arguments in [
    ("runtimeService", ["systemctl", "is-active", "nmt-poc-20261116-containerd"]),
    (
        "maasControllerService",
        ["systemctl", "is-active", "nmt-poc-maas-controller-resume"],
    ),
    ("containers", CTR + ["containers", "list"]),
    ("tasks", CTR + ["tasks", "list"]),
    ("mounts", ["findmnt", "-rn", "-o", "TARGET,SOURCE,FSTYPE,OPTIONS"]),
    ("loops", ["losetup", "--json", "--list"]),
    ("namespaces", ["ip", "netns", "list"]),
    ("tables", ["nft", "list", "tables"]),
    ("memory", ["free", "-b"]),
    ("disk", ["df", "-B1", str(ROOT)]),
]:
    result = command(arguments)
    if name in ["mounts", "tables", "namespaces"]:
        result["stdout"] = "\n".join(
            line
            for line in result["stdout"].splitlines()
            if any(value in line for value in [str(ROOT), "nmt", "npoc", "nmaas"])
        )
    if name == "loops":
        value = json.loads(result["stdout"])
        result["stdout"] = json.dumps(
            [
                item
                for item in value["loopdevices"]
                if item.get("back-file", "").startswith(str(ROOT) + "/")
            ]
        )
    report["cases"][name] = result
processes = []
for directory in pathlib.Path("/proc").iterdir():
    if not directory.name.isdigit():
        continue
    try:
        arguments = (directory / "cmdline").read_bytes().split(b"\0")
        binary = arguments[0].decode(errors="replace")
        if not any(
            value in binary
            for value in ["qemu-system", "virtiofsd", "containerd-shim-kata"]
        ):
            continue
        if str(ROOT).encode() in b" ".join(arguments) or b"nmt-poc-" in b" ".join(
            arguments
        ):
            processes.append(
                {
                    "pid": int(directory.name),
                    "binary": binary,
                    "arguments": [
                        value.decode(errors="replace") for value in arguments if value
                    ],
                }
            )
    except (FileNotFoundError, ProcessLookupError):
        continue
report["ownedProcesses"] = processes
(ROOT / "evidence/owned-resource-audit.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
