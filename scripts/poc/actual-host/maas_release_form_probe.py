import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
program = """
import json
import pathlib

base = next(path for path in pathlib.Path("/snap/maas/current").rglob("ephemeral.py") if str(path).endswith("maasserver/forms/ephemeral.py"))
source = base.read_text()
output = {}
for symbol in ["class ReleaseForm", "    def get_script_param_dict"]:
    start = source.index(symbol)
    end = source.find("\\n    def ", start + len(symbol))
    output[symbol] = source[start:end if end != -1 else None]
print(json.dumps(output))
"""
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
        "sudo python3 -",
    ],
    input=program,
    check=False,
    capture_output=True,
    text=True,
    timeout=30,
)
report = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr[-1000:],
}
(ROOT / "evidence/maas-release-form.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
