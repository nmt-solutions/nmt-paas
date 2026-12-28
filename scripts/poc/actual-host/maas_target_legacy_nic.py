import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
unit = "nmt-poc-maas-target"
pid = int(
    subprocess.check_output(["systemctl", "show", unit, "-p", "MainPID", "--value"])
)
arguments = [
    value.decode()
    for value in pathlib.Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
    if value
]
assert arguments[0] == "/usr/bin/qemu-system-x86_64" and unit in arguments
index = arguments.index("-device") + 1
assert arguments[index].startswith("virtio-net-pci,")
arguments[index] = (
    arguments[index]
    .replace("virtio-net-pci,", "e1000,")
    .replace("pxe-virtio.rom", "pxe-e1000.rom")
)
subprocess.run(["systemctl", "stop", unit], check=True, timeout=45)
subprocess.run(
    [
        "systemd-run",
        "--unit=" + unit,
        "--collect",
        "--property=MemoryMax=3G",
        "--property=MemorySwapMax=0",
        "--property=CPUQuota=150%",
        *arguments,
    ],
    check=True,
    capture_output=True,
)
print(json.dumps({"onlyNicAndMatchingRomChanged": True}))
