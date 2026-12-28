import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "maas-lab/QUARANTINED_TARGET").is_file()
token = (ROOT / "secrets/virtual-bmc.token").read_text().strip()
program = """
import json
import urllib.error
import urllib.request

request = urllib.request.Request("http://172.31.244.1:19090/target/on", data=b"", headers={"Authorization": "Bearer " + __TOKEN__}, method="POST")
try:
    response = urllib.request.urlopen(request, timeout=10)
    status = response.status
except urllib.error.HTTPError as error:
    status = error.code
print(json.dumps({"powerOnHttpStatus": status}))
assert status == 409
""".replace("__TOKEN__", json.dumps(token))
result = subprocess.run(
    [
        "ssh",
        "-i",
        str(ROOT / "secrets/maas-lab-ssh"),
        "-p",
        "22022",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "UserKnownHostsFile=" + str(ROOT / "maas-lab/known_hosts"),
        "pocoperator@127.0.0.1",
        "python3 -",
    ],
    input=program,
    check=False,
    capture_output=True,
    text=True,
    timeout=30,
)
assert result.returncode == 0
guard = json.loads(result.stdout)
assert guard["powerOnHttpStatus"] == 409
path = ROOT / "evidence/maas-sanitization.json"
report = json.loads(path.read_text())
report["localBmcPowerOnDeniedHttpStatus"] = 409
report["quarantineGuardProved"] = True
path.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({"quarantineGuardProved": True, "powerOnHttpStatus": 409}))
