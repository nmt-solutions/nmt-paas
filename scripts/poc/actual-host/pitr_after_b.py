import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import time

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
VOLUME = ROOT / "pg-volume"
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
report = {
    "cases": {},
    "fixtureCorrection": "A commit after the requested after-B timestamp is needed so recovery can prove the target was reached.",
}


def run(name, command, required=True):
    result = subprocess.run(
        command, capture_output=True, text=True, timeout=90, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-5000:],
        "stderr": result.stderr[-2500:],
    }
    (ROOT / "evidence/pitr-after-b.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    if required and result.returncode:
        raise RuntimeError(name + " failed")
    return result


def execute(name, command, identifier="nmt-poc-pg-main", required=True):
    return run(
        name,
        CTR
        + ["tasks", "exec", "--exec-id", "pitr-fix-" + str(time.time_ns()), identifier]
        + command,
        required,
    )


execute(
    "commitAfterTarget",
    [
        "/usr/bin/psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "/volume/socket",
        "-U",
        "nmt_admin",
        "-d",
        "postgres",
        "-c",
        "INSERT INTO poc_timeline VALUES ('C-after-target'); SELECT pg_switch_wal();",
    ],
)
for attempt in range(40):
    if not list((VOLUME / "pgdata/pg_wal/archive_status").glob("*.ready")):
        break
    time.sleep(0.25)
old = json.loads((ROOT / "evidence/postgres-recovery.json").read_text())
restore_source = VOLUME / "restore-fixture"
key = ROOT / "secrets/incremental-wal-key"
key.write_bytes(os.urandom(32))
key.chmod(0o600)
nonce = os.urandom(12)
encryptor = Cipher(algorithms.AES(key.read_bytes()), modes.GCM(nonce)).encryptor()
encrypted = ROOT / "backup-objects/incremental-wal.aes-gcm"
source = subprocess.Popen(
    ["tar", "-cf", "-", "-C", str(VOLUME), "archive"],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
)
with encrypted.open("wb") as output:
    while block := source.stdout.read(1024 * 1024):
        output.write(encryptor.update(block))
    output.write(encryptor.finalize())
assert source.wait(timeout=60) == 0
quarantine = VOLUME / "incremental-wal-verified.tar"
decryptor = Cipher(
    algorithms.AES(key.read_bytes()), modes.GCM(nonce, encryptor.tag)
).decryptor()
with encrypted.open("rb") as source, quarantine.open("wb") as output:
    while block := source.read(1024 * 1024):
        output.write(decryptor.update(block))
    output.write(decryptor.finalize())
run(
    "installAuthenticatedWal",
    ["tar", "-xf", str(quarantine), "-C", str(restore_source)],
)
quarantine.unlink()
report["encryptedIncrementalWal"] = {
    "sha256": hashlib.file_digest(encrypted.open("rb"), "sha256").hexdigest(),
    "nonce": nonce.hex(),
    "tag": encryptor.tag.hex(),
    "keyReference": "incremental-wal-key outside objects",
}

target = ROOT / "pg-restore-volume/afterB-corrected"
target.mkdir()
shutil.copytree(restore_source / "backups/base", target / "pgdata", symlinks=True)
shutil.copytree(
    restore_source / "backups/tablespace", target / "customer", symlinks=True
)
(target / "socket").mkdir()
for link in (target / "pgdata/pg_tblspc").iterdir():
    assert link.is_symlink()
    link.unlink()
    link.symlink_to("/volume/customer")
for path in [target, *target.rglob("*")]:
    os.chown(path, 999, 999, follow_symlinks=False)
(target / "pgdata/recovery.signal").touch()
configuration = (ROOT / "pg-config/postgresql.conf").read_text()
configuration += (
    "\narchive_mode=off\nrestore_command='cp /archive/%f %p'\nrecovery_target_time='"
    + old["targets"]["afterB"]
    + "'\nrecovery_target_action='promote'\n"
)
(target / "postgresql.conf").write_text(configuration)
identifier = "nmt-poc-pitr-afterb-corrected"
run(
    "startCorrectedRestore",
    CTR
    + [
        "run",
        "--detach",
        "--runtime",
        "io.containerd.kata.v2",
        "--runtime-config-path",
        "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml",
        "--mount",
        "type=bind,src=" + str(target) + ",dst=/volume,options=rbind:rw",
        "--mount",
        "type=bind,src="
        + str(restore_source / "archive")
        + ",dst=/archive,options=rbind:ro",
        "--memory-limit",
        "1000001536",
        "--cpu-quota",
        "25000",
        "--cpu-period",
        "100000",
        "--user",
        "999:999",
        "docker.io/library/postgres:18.6-bookworm",
        identifier,
        "/usr/lib/postgresql/18/bin/postgres",
        "-D",
        "/volume/pgdata",
        "-c",
        "config_file=/volume/postgresql.conf",
    ],
)
for attempt in range(30):
    result = execute(
        "restoredRows",
        [
            "/usr/bin/psql",
            "-X",
            "-At",
            "-h",
            "/volume/socket",
            "-U",
            "nmt_admin",
            "-d",
            "postgres",
            "-c",
            "SELECT string_agg(marker,',' ORDER BY marker) FROM poc_timeline;",
        ],
        identifier,
        required=False,
    )
    if result.returncode == 0:
        break
    time.sleep(0.25)
report["targetResult"] = {
    "expected": "A,B",
    "observed": result.stdout.strip(),
    "passed": result.returncode == 0 and result.stdout.strip() == "A,B",
}
execute(
    "stopCorrectedRestore",
    [
        "/usr/lib/postgresql/18/bin/pg_ctl",
        "-D",
        "/volume/pgdata",
        "-m",
        "fast",
        "-w",
        "stop",
    ],
    identifier,
    required=False,
)
run(
    "deleteCorrectedTask",
    CTR + ["tasks", "delete", "--force", identifier],
    required=False,
)
run(
    "deleteCorrectedContainer",
    CTR + ["containers", "delete", identifier],
    required=False,
)
(ROOT / "evidence/pitr-after-b.json").write_text(json.dumps(report, indent=2) + "\n")
print(
    json.dumps(
        {
            "targetResult": report["targetResult"],
            "encryptedIncrementalWal": report["encryptedIncrementalWal"],
        }
    )
)
