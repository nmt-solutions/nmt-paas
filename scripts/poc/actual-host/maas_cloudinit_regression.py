import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
program = """
import json
import pathlib
import tempfile
import yaml
from cloudinit.config import cc_write_files

report = {"scope": "actual cloud-init write_files module regression inside the disposable controller VM; not a new full MAAS deployment"}
marker = {"systemId": "dxhy4x", "kind": "POC bootstrap regression"}
with tempfile.TemporaryDirectory(prefix="nmt-poc-cloudinit-", dir="/var/tmp") as directory:
    path = pathlib.Path(directory) / "bootstrap.json"
    bad = "write_files:\\n  - path: " + str(path) + "\\n    content: " + json.dumps(marker) + "\\n"
    old_config = yaml.safe_load(bad)
    assert isinstance(old_config["write_files"][0]["content"], dict)
    try:
        cc_write_files.write_files("nmt-poc", old_config["write_files"], "root:root")
        raise AssertionError("Original fixture error was not reproduced")
    except AttributeError as error:
        assert "encode" in str(error)
        report["oldErrorType"] = type(error).__name__
    corrected = "write_files:\\n  - path: " + str(path) + "\\n    content: |\\n      " + json.dumps(marker) + "\\n"
    new_config = yaml.safe_load(corrected)
    assert isinstance(new_config["write_files"][0]["content"], str)
    cc_write_files.write_files("nmt-poc", new_config["write_files"], "root:root")
    assert json.loads(path.read_text()) == marker
    report["correctedModuleWriteVerified"] = True
report["temporaryFilesRemoved"] = True
print(json.dumps(report))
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
(ROOT / "evidence/maas-cloudinit-regression.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
assert result.returncode == 0
