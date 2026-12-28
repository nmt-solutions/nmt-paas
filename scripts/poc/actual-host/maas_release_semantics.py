import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
program = """
import hashlib
import json
import pathlib

paths = [path for path in pathlib.Path("/snap/maas/current").rglob("machines.py") if str(path).endswith("maasserver/api/machines.py")]
assert len(paths) == 1
source = paths[0].read_text()
start = source.index("    def release(self, request, system_id):")
end = source.index("    def ", start + 10)
print(json.dumps({"sourcePath": str(paths[0]), "sha256": hashlib.sha256(source.encode()).hexdigest(), "releaseFunction": source[start:end]}))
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
    timeout=60,
)
report = {
    "exit": result.returncode,
    "stdout": result.stdout,
    "stderr": result.stderr[-1000:],
}
(ROOT / "evidence/maas-release-semantics.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
if result.returncode == 0:
    source = json.loads(result.stdout)["releaseFunction"].splitlines()
    print("\n".join(source[-40:]))
else:
    print(json.dumps(report))
