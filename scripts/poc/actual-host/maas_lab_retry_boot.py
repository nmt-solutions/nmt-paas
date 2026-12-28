import json
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import ROOT, command

LAB = ROOT / "maas-lab"
assert (ROOT / "OWNED_BY_NMT_POC").exists()
report = {
    "scope": "Ubuntu-packaged QEMU for trusted MAAS lab VMs only; selected public Kata/QEMU workload stack unchanged",
    "initialBlocker": "The minimal Kata QEMU build omits the user network backend",
    "cases": {},
}


def run(name, arguments, timeout=120, required=True):
    result = command(arguments, timeout)
    report["cases"][name] = result
    (ROOT / "evidence/maas-lab-boot.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    if required and result["exit"]:
        raise RuntimeError(name + " failed")
    return result


run(
    "installTrustedLabVmm",
    ["apt-get", "-q", "-y", "--no-install-recommends", "install", "qemu-system-x86"],
    timeout=300,
)
run("trustedLabVmmVersion", ["/usr/bin/qemu-system-x86_64", "--version"])
arguments = [
    "systemd-run",
    "--unit=nmt-poc-maas-controller-full",
    "--collect",
    "--property=MemoryMax=5G",
    "--property=MemorySwapMax=0",
    "--property=CPUQuota=250%",
    "/usr/bin/qemu-system-x86_64",
    "-name",
    "nmt-poc-maas-controller",
    "-machine",
    "q35,accel=kvm",
    "-cpu",
    "host",
    "-smp",
    "2",
    "-m",
    "4096",
    "-bios",
    "/usr/share/seabios/bios-256k.bin",
    "-display",
    "none",
    "-vga",
    "none",
    "-serial",
    "file:" + str(LAB / "controller-serial.log"),
    "-monitor",
    "none",
    "-qmp",
    "unix:" + str(LAB / "controller-qmp.sock") + ",server=on,wait=off",
    "-drive",
    "file=" + str(LAB / "controller.qcow2") + ",format=qcow2,if=virtio",
    "-drive",
    "file=" + str(LAB / "seed.iso") + ",media=cdrom,readonly=on",
    "-boot",
    "c",
    "-netdev",
    "user,id=wan,hostfwd=tcp:127.0.0.1:22022-:22,hostfwd=tcp:127.0.0.1:25240-:5240",
    "-device",
    "virtio-net-pci,netdev=wan,mac=52:54:00:6e:6d:01,romfile=",
    "-netdev",
    "tap,id=fabric,ifname=nmaas-ctrl,script=no,downscript=no",
    "-device",
    "virtio-net-pci,netdev=fabric,mac=52:54:00:6e:6d:02,romfile=",
]
run("startController", arguments)
key = ROOT / "secrets/maas-lab-ssh"
ssh = [
    "ssh",
    "-i",
    str(key),
    "-p",
    "22022",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "UserKnownHostsFile=" + str(LAB / "known_hosts"),
    "-o",
    "ConnectTimeout=3",
    "pocoperator@127.0.0.1",
]
for attempt in range(90):
    ready = run("controllerSsh", ssh + ["true"], required=False)
    if ready["exit"] == 0:
        break
    time.sleep(1)
assert ready["exit"] == 0
run(
    "controllerOs",
    ssh + ["cat /etc/os-release; uname -r; cloud-init status --wait"],
    timeout=120,
)
print(json.dumps(report))
