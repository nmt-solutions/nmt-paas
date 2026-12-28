import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
LAB = ROOT / "maas-lab"
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
key = ROOT / "secrets/maas-lab-ssh"
options = [
    "-i",
    str(key),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UserKnownHostsFile=" + str(LAB / "known_hosts"),
]
ssh = ["ssh", *options, "-p", "22022", "pocoperator@127.0.0.1"]
copy = subprocess.run(
    [
        "scp",
        *options,
        "-P",
        "22022",
        str(LAB / "install_controller.py"),
        "pocoperator@127.0.0.1:/tmp/nmt-poc-maas-install.py",
    ],
    capture_output=True,
    text=True,
    timeout=30,
    check=False,
)
assert copy.returncode == 0
result = subprocess.run(
    ssh + ["sudo python3 /tmp/nmt-poc-maas-install.py"],
    capture_output=True,
    text=True,
    timeout=1800,
    check=False,
)
report = {
    "exit": result.returncode,
    "stageOutput": result.stdout[-8000:],
    "stderr": result.stderr[-3000:],
}
if result.returncode == 0:
    exported = subprocess.run(
        ssh + ["sudo cat /root/nmt-poc-maas-controller/apikey"],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    credential = ROOT / "secrets/maas-lab.apikey"
    credential.write_text(exported.stdout.strip())
    credential.chmod(0o600)
    exported_report = subprocess.run(
        ssh + ["sudo cat /root/nmt-poc-maas-controller/report.json"],
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    report["controllerReport"] = json.loads(exported_report.stdout)
    report["apiKeyExportedPrivately"] = True
(ROOT / "evidence/maas-installation.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
