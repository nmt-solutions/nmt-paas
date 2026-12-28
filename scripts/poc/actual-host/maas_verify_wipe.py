import hashlib
import json
import subprocess
import sys

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host/maas-lab")
from maas_api import ROOT, api, token

status, machine = api("machines/dxhy4x/")
assert status == 200 and machine["status_name"] == "Ready" and machine["owner"] is None
assert (
    subprocess.run(
        ["systemctl", "is-active", "nmt-poc-maas-target"],
        check=False,
        capture_output=True,
    ).returncode
    != 0
)
lab = ROOT / "maas-lab"
disk = lab / "target.qcow2"
assert disk.is_file() and not disk.is_symlink()
raw = lab / "verified-wiped-target.raw"
if raw.exists():
    previous = json.loads((ROOT / "evidence/maas-wipe-diagnosis.json").read_text())
    assert previous["syntheticCanaryPresent"] and raw.is_file() and not raw.is_symlink()
    assert raw.stat().st_size == previous["logicalDiskBytesRead"]
    # Remove only the derived copy from the failed first erase, never the VM
    # disk. Its hash and surviving-canary evidence remain in the diagnosis.
    raw.unlink()
subprocess.run(
    [
        "qemu-img",
        "convert",
        "-f",
        "qcow2",
        "-O",
        "raw",
        "-S",
        "4k",
        str(disk),
        str(raw),
    ],
    check=True,
    capture_output=True,
    timeout=180,
)
digest = hashlib.sha256()
read_bytes = 0
nonzero = 0
canary_found = False
canary = b"NMT_POC_DISPOSABLE_DISK_CANARY_20261116"
with raw.open("rb") as stream:
    while chunk := stream.read(8 * 1024**2):
        digest.update(chunk)
        read_bytes += len(chunk)
        nonzero += len(chunk) - chunk.count(0)
        canary_found = canary_found or canary in chunk
report = {
    "target": "dxhy4x",
    "logicalDiskBytesRead": read_bytes,
    "logicalDiskSha256": digest.hexdigest(),
    "nonzeroBytes": nonzero,
    "syntheticCanaryPresent": canary_found,
    "scope": "Full logical virtual-disk read after actual MAAS erase; not host SSD physical-media sanitization",
}
(ROOT / "evidence/maas-sanitization.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
assert read_bytes == 24 * 1024**3 and nonzero == 0 and not canary_found
raw.unlink()
status, keys = api("account/prefs/sshkeys/")
assert status == 200
owned_key = (ROOT / "secrets/maas-lab-ssh.pub").read_text().split()[:2]
removed = []
for key in keys:
    if key["key"].split()[:2] == owned_key:
        code, _body = api(f"account/prefs/sshkeys/{key['id']}/", "DELETE")
        assert code == 204
        removed.append(key["id"])
report["revokedTargetSshKeyIds"] = removed
status, _body = api(
    "account/?op=delete_authorisation_token", "POST", {"token_key": token}
)
report["revokeApiTokenHttpStatus"] = status
code, _body = api("machines/")
report["revokedTokenMachineReadHttpStatus"] = code
assert status in [200, 204] and code in [401, 403]
(ROOT / "secrets/maas-lab.apikey").unlink()
(ROOT / "evidence/maas-sanitization.json").write_text(
    json.dumps(report, indent=2) + "\n"
)
print(json.dumps(report))
