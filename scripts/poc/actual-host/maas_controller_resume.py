import json
import pathlib
import socket
import subprocess
import sys

PRIMARY_ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
if (PRIMARY_ROOT / "OWNED_BY_NMT_POC").is_file():
    (PRIMARY_ROOT / "maas-lab/resume_controller.py").write_text(
        pathlib.Path(__file__).read_text()
    )
    print(json.dumps({"stagedForDisposableController": True}))
    sys.exit(0)

assert socket.gethostname() == "nmt-poc-maas-controller"
ROOT = pathlib.Path("/root/nmt-poc-maas-controller")
report = json.loads((ROOT / "report.json").read_text())
password = (ROOT / "admin-password").read_text()
result = subprocess.run(
    [
        "/snap/bin/maas",
        "createadmin",
        "--username",
        "pocadmin",
        "--email",
        "pocadmin@localhost",
        "--ssh-import",
        "",
    ],
    input=password + "\n" + password + "\n",
    capture_output=True,
    text=True,
    timeout=180,
    check=False,
)
output = (result.stdout + result.stderr).replace(password, "<REDACTED>")
report["cases"]["createLabAdministrator"] = {
    "exit": result.returncode,
    "output": output[-3000:],
}
(ROOT / "report.json").write_text(json.dumps(report, indent=2) + "\n")
assert result.returncode == 0 or "already exists" in output
key = subprocess.run(
    ["/snap/bin/maas", "apikey", "--username", "pocadmin"],
    capture_output=True,
    text=True,
    check=True,
    timeout=120,
).stdout.strip()
assert len(key.split(":")) == 3
(ROOT / "apikey").write_text(key)
(ROOT / "apikey").chmod(0o600)
for arguments in [
    ["sysctl", "-q", "-w", "net.ipv4.ip_forward=1"],
    [
        "iptables",
        "-t",
        "nat",
        "-A",
        "POSTROUTING",
        "-s",
        "172.31.244.0/24",
        "-o",
        "wan0",
        "-j",
        "MASQUERADE",
    ],
]:
    subprocess.run(arguments, check=True, capture_output=True)
report["apiKeyStoredPrivately"] = True
report["apiUrl"] = "http://172.31.244.2:5240/MAAS/api/2.0/"
(ROOT / "report.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({"administratorReady": True, "apiKeyStoredPrivately": True}))
