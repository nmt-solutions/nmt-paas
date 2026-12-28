import json
import os
import pathlib
import socket
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
LAB = ROOT / "maas-lab"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
unit = "nmt-poc-maas-target"
if not (LAB / "target-qmp.sock").exists():
    pid = int(
        subprocess.check_output(["systemctl", "show", unit, "-p", "MainPID", "--value"])
    )
    arguments = [
        value.decode()
        for value in pathlib.Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
        if value
    ]
    assert arguments[0] == "/usr/bin/qemu-system-x86_64" and unit in arguments
    subprocess.run(["systemctl", "stop", unit], check=True, timeout=45)
    arguments += [
        "-qmp",
        "unix:" + str(LAB / "target-qmp.sock") + ",server=on,wait=off",
    ]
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
connection = socket.socket(socket.AF_UNIX)
connection.settimeout(10)
connection.connect(str(LAB / "target-qmp.sock"))
stream = connection.makefile("rwb", buffering=0)
greeting = json.loads(stream.readline())


def qmp(command, arguments=None):
    request = {"execute": command}
    if arguments:
        request["arguments"] = arguments
    stream.write(json.dumps(request).encode() + b"\n")
    while True:
        response = json.loads(stream.readline())
        if "return" in response or "error" in response:
            return response


qmp("qmp_capabilities")
screen = "/tmp/nmt-poc-maas-target-screen.png"
report = {
    "status": qmp("query-status"),
    "cpus": qmp("query-cpus-fast"),
    "screen": qmp("screendump", {"filename": screen, "format": "png"}),
}
if pathlib.Path(screen).is_file():
    os.chmod(screen, 0o644)
(ROOT / "evidence/maas-target-diagnosis.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
