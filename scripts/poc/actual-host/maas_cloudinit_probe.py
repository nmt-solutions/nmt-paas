import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
program = """
import inspect
import json
from cloudinit.config import cc_write_files
print(json.dumps({"handle": str(inspect.signature(cc_write_files.handle)), "writeFiles": str(inspect.signature(cc_write_files.write_files))}))
print(inspect.getsource(cc_write_files.handle))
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
print(result.stdout)
assert result.returncode == 0
