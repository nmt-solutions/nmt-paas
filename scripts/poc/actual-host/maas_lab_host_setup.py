import hashlib
import ipaddress
import json
import os
import pathlib
import socket
import sys
import time
import urllib.request

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import ROOT, command

LAB = ROOT / "maas-lab"
LAB.mkdir(mode=0o700)
report = {
    "scope": "isolated disposable MAAS controller and virtual target; no reimage of the supplied host",
    "reservation": {
        "controllerMemoryBytes": 4294967296,
        "targetMemoryBytes": 2147483648,
        "combinedMemoryWithTwoSandboxFloorsBytes": 8589934592,
        "reservedVirtualDiskBytes": 51539607552,
    },
    "cases": {},
}


def save():
    (ROOT / "evidence/maas-lab-host.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments, timeout=120, required=True):
    result = command(arguments, timeout=timeout)
    report["cases"][name] = result
    save()
    if required and result["exit"]:
        raise RuntimeError(name + " failed")
    return result


memory = (
    int(
        next(
            line.split()[1]
            for line in pathlib.Path("/proc/meminfo").read_text().splitlines()
            if line.startswith("MemTotal:")
        )
    )
    * 1024
)
assert report["reservation"]["combinedMemoryWithTwoSandboxFloorsBytes"] <= memory * 0.8
free_bytes = os.statvfs(ROOT).f_bavail * os.statvfs(ROOT).f_frsize
assert free_bytes - 35105913447 > report["reservation"]["reservedVirtualDiskBytes"]
routes = json.loads(run("routeInspection", ["ip", "-j", "route", "show"])["stdout"])
for route in routes:
    destination = route.get("dst", "default")
    if destination != "default":
        network = ipaddress.ip_network(destination, strict=False)
        assert not network.overlaps(ipaddress.ip_network("172.31.244.0/24")), (
            "POC lab subnet overlaps an existing route"
        )
# Keep physical interface addresses out of public evidence.
report["cases"]["routeInspection"] = {"exit": 0, "overlapFound": False}
for port in [22022, 25240]:
    with socket.socket() as check:
        check.bind(("127.0.0.1", port))

run(
    "installTrustedLabPrerequisites",
    [
        "apt-get",
        "-q",
        "-y",
        "--no-install-recommends",
        "install",
        "seabios",
        "ipxe-qemu",
        "qemu-utils",
        "genisoimage",
    ],
    timeout=300,
)
base = LAB / "noble-server-cloudimg-amd64.img"
with urllib.request.urlopen(
    "https://cloud-images.ubuntu.com/noble/current/SHA256SUMS", timeout=30
) as response:
    sums = response.read().decode()
expected = next(
    line.split()[0]
    for line in sums.splitlines()
    if line.endswith("*noble-server-cloudimg-amd64.img")
)
with (
    urllib.request.urlopen(
        "https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img",
        timeout=60,
    ) as response,
    base.open("wb") as output,
):
    while block := response.read(1024 * 1024):
        output.write(block)
actual = hashlib.file_digest(base.open("rb"), "sha256").hexdigest()
assert actual == expected
report["ubuntuCloudImageSha256"] = actual
base.chmod(0o600)
key = ROOT / "secrets/maas-lab-ssh"
run(
    "generateLabSshIdentity",
    ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)],
)
public_key = pathlib.Path(str(key) + ".pub").read_text().strip()
seed = LAB / "seed"
seed.mkdir()
(seed / "user-data").write_text(
    """#cloud-config
users:
  - name: pocoperator
    groups: [sudo]
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    lock_passwd: true
    ssh_authorized_keys:
      - """
    + public_key
    + """
ssh_pwauth: false
disable_root: true
"""
)
(seed / "meta-data").write_text(
    "instance-id: nmt-poc-maas-controller\nlocal-hostname: nmt-poc-maas-controller\n"
)
(seed / "network-config").write_text("""version: 2
ethernets:
  wan0:
    match:
      macaddress: '52:54:00:6e:6d:01'
    set-name: wan0
    dhcp4: true
  fabric0:
    match:
      macaddress: '52:54:00:6e:6d:02'
    set-name: fabric0
    addresses: [172.31.244.2/24]
    dhcp4: false
    dhcp6: false
    accept-ra: false
""")
run(
    "createCloudInitSeed",
    [
        "genisoimage",
        "-quiet",
        "-output",
        str(LAB / "seed.iso"),
        "-volid",
        "cidata",
        "-joliet",
        "-rock",
        str(seed / "user-data"),
        str(seed / "meta-data"),
        str(seed / "network-config"),
    ],
)
run(
    "createControllerDisk",
    [
        "qemu-img",
        "create",
        "-f",
        "qcow2",
        "-F",
        "qcow2",
        "-b",
        str(base),
        str(LAB / "controller.qcow2"),
        "24G",
    ],
)
run(
    "createTargetDisk",
    ["qemu-img", "create", "-f", "qcow2", str(LAB / "target.qcow2"), "24G"],
)
run("createPrivateBridge", ["ip", "link", "add", "nmaasbr0", "type", "bridge"])
run("privateBridgeAddress", ["ip", "addr", "add", "172.31.244.1/24", "dev", "nmaasbr0"])
run("privateBridgeUp", ["ip", "link", "set", "nmaasbr0", "up"])
for tap in ["nmaas-ctrl", "nmaas-target"]:
    run("create-" + tap, ["ip", "tuntap", "add", "dev", tap, "mode", "tap"])
    run("attach-" + tap, ["ip", "link", "set", tap, "master", "nmaasbr0"])
    run("up-" + tap, ["ip", "link", "set", tap, "up"])
arguments = [
    "systemd-run",
    "--unit=nmt-poc-maas-controller",
    "--collect",
    "--property=MemoryMax=5G",
    "--property=MemorySwapMax=0",
    "--property=CPUQuota=250%",
    "/opt/kata/bin/qemu-system-x86_64",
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
run("startControllerVm", arguments)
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
for attempt in range(60):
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
report["controllerSshVerified"] = True
report["scopeLimit"] = (
    "Virtual target proves MAAS software flow only. Physical BMC/power, sanitization guarantees and production network policy still need suitable actual targets."
)
save()
print(json.dumps(report))
