import json
import pathlib
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
LAB = ROOT / "maas-lab"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
unit = "nmt-poc-maas-controller-full"
pid = int(
    subprocess.check_output(["systemctl", "show", unit, "-p", "MainPID", "--value"])
)
arguments = pathlib.Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
arguments = [value.decode() for value in arguments if value]
assert arguments[0] == "/usr/bin/qemu-system-x86_64"
assert "nmt-poc-maas-controller" in arguments
assert "file=" + str(LAB / "controller.qcow2") + ",format=qcow2,if=virtio" in arguments
assert (
    int(pathlib.Path("/proc/meminfo").read_text().split("MemTotal:")[1].split()[0])
    * 1024
    >= 16000000000
)
subprocess.run(["systemctl", "stop", unit], check=True, timeout=60)
arguments[arguments.index("-m") + 1] = "6144"
subprocess.run(
    [
        "systemd-run",
        "--unit=nmt-poc-maas-controller-resume",
        "--collect",
        "--property=MemoryMax=7G",
        "--property=MemorySwapMax=0",
        "--property=CPUQuota=250%",
        *arguments,
    ],
    check=True,
    capture_output=True,
)
options = [
    "-i",
    str(ROOT / "secrets/maas-lab-ssh"),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UserKnownHostsFile=" + str(LAB / "known_hosts"),
    "-o",
    "ConnectTimeout=3",
]
ssh = ["ssh", *options, "-p", "22022", "pocoperator@127.0.0.1"]
for attempt in range(90):
    ready = subprocess.run(ssh + ["true"], capture_output=True, check=False)
    if ready.returncode == 0:
        break
    time.sleep(1)
assert ready.returncode == 0
subprocess.run(
    [
        "scp",
        *options,
        "-P",
        "22022",
        str(LAB / "resume_controller.py"),
        "pocoperator@127.0.0.1:/tmp/nmt-poc-maas-resume.py",
    ],
    check=True,
    capture_output=True,
)
result = subprocess.run(
    ssh + ["sudo python3 /tmp/nmt-poc-maas-resume.py"],
    capture_output=True,
    text=True,
    timeout=360,
    check=False,
)
report = {
    "resumeExit": result.returncode,
    "output": result.stdout[-2000:],
    "stderr": result.stderr[-2000:],
    "guestMemoryMiB": 6144,
    "wholeControllerMemoryMaxBytes": 7 * 1024**3,
}
if result.returncode == 0:
    key = subprocess.check_output(
        ssh + ["sudo cat /root/nmt-poc-maas-controller/apikey"], text=True
    ).strip()
    path = ROOT / "secrets/maas-lab.apikey"
    path.write_text(key)
    path.chmod(0o600)
    report["apiKeyExportedPrivately"] = True
(ROOT / "evidence/maas-resume.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report))
