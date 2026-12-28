import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
VOLUME = ROOT / "pg-volume"
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {
    "cases": {},
    "transport": "real local base backup and WAL archive; encrypted backup object; actual R2 not tested",
}


def save():
    (ROOT / "evidence/postgres-recovery.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments, timeout=180, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-10000:],
        "stderr": result.stderr[-4000:],
    }
    save()
    if required and result.returncode:
        print(json.dumps({name: report["cases"][name]}))
        raise RuntimeError(name + " failed")
    return result


def execute(name, command, identifier="nmt-poc-pg-main", required=True, timeout=180):
    return run(
        name,
        CTR
        + ["tasks", "exec", "--exec-id", "pg-rec-" + str(time.time_ns()), identifier]
        + command,
        timeout=timeout,
        required=required,
    )


def sql(name, query, identifier="nmt-poc-pg-main", required=True):
    return execute(
        name,
        [
            "/usr/bin/psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-At",
            "-h",
            "/volume/socket",
            "-U",
            "nmt_admin",
            "-d",
            "postgres",
            "-c",
            query,
        ],
        identifier=identifier,
        required=required,
    )


sql("createTimeline", "CREATE TABLE poc_timeline (marker text PRIMARY KEY);")
execute(
    "realBaseBackup",
    [
        "/usr/lib/postgresql/18/bin/pg_basebackup",
        "-h",
        "/volume/socket",
        "-U",
        "nmt_admin",
        "-D",
        "/volume/backups/base",
        "--wal-method=stream",
        "--checkpoint=fast",
        "--manifest-checksums=SHA256",
        "--tablespace-mapping=/volume/customer=/volume/backups/tablespace",
    ],
    timeout=300,
)
execute(
    "verifyBackupManifest",
    ["/usr/lib/postgresql/18/bin/pg_verifybackup", "/volume/backups/base"],
    timeout=120,
)
sql("markerA", "INSERT INTO poc_timeline VALUES ('A');")
target_before = sql("targetBeforeB", "SELECT clock_timestamp();").stdout.strip()
time.sleep(0.1)
sql("markerB", "INSERT INTO poc_timeline VALUES ('B');")
target_after = sql("targetAfterB", "SELECT clock_timestamp();").stdout.strip()
sql("archiveSwitch", "SELECT pg_switch_wal();")
for attempt in range(40):
    done = list((VOLUME / "pgdata/pg_wal/archive_status").glob("*.ready"))
    if not done:
        break
    time.sleep(0.25)
report["targets"] = {"beforeB": target_before, "afterB": target_after}
sql(
    "archiveStatus",
    "SELECT archived_count,last_archived_wal,failed_count FROM pg_stat_archiver;",
)

# Keys are generated outside the encrypted object directory and never added to
# the archive. The archive transport is a local provider-independent fixture.
run(
    "installCryptoPrerequisite",
    [
        "apt-get",
        "-q",
        "-y",
        "--no-install-recommends",
        "install",
        "python3-cryptography",
    ],
    timeout=300,
)
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

objects = ROOT / "backup-objects"
objects.mkdir(exist_ok=True)
key_file = ROOT / "secrets/backup-key-v1"
key_file.write_bytes(os.urandom(32))
key_file.chmod(0o600)
nonce = os.urandom(12)
encryptor = Cipher(algorithms.AES(key_file.read_bytes()), modes.GCM(nonce)).encryptor()
plaintext_hash = hashlib.sha256()
object_file = objects / "base-and-wal.aes-gcm"
tar = subprocess.Popen(
    [
        "tar",
        "-cf",
        "-",
        "-C",
        str(VOLUME),
        "backups/base",
        "backups/tablespace",
        "archive",
    ],
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
)
with object_file.open("wb") as output:
    while block := tar.stdout.read(1024 * 1024):
        plaintext_hash.update(block)
        output.write(encryptor.update(block))
    output.write(encryptor.finalize())
assert tar.wait(timeout=60) == 0
manifest = {
    "algorithm": "AES-256-GCM",
    "nonce": nonce.hex(),
    "tag": encryptor.tag.hex(),
    "sha256": hashlib.file_digest(object_file.open("rb"), "sha256").hexdigest(),
    "keyReference": "backup-key-v1; stored separately from objects",
    "bytes": object_file.stat().st_size,
}
(objects / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
report["encryptedBackup"] = manifest

restore = VOLUME / "restore-fixture"
restore.mkdir(mode=0o700)
decryptor = Cipher(
    algorithms.AES(key_file.read_bytes()), modes.GCM(nonce, encryptor.tag)
).decryptor()
untar = subprocess.Popen(
    ["tar", "-xf", "-", "-C", str(restore)],
    stdin=subprocess.PIPE,
    stderr=subprocess.PIPE,
)
with object_file.open("rb") as source:
    while block := source.read(1024 * 1024):
        untar.stdin.write(decryptor.update(block))
    untar.stdin.write(decryptor.finalize())
untar.stdin.close()
assert untar.wait(timeout=60) == 0
report["authenticatedDecryption"] = True

# Re-encrypt the same independently recoverable bytes under a separately held
# replacement key. A wrong key must fail authentication before restoration.
replacement_key = ROOT / "secrets/backup-key-v2"
replacement_key.write_bytes(os.urandom(32))
replacement_key.chmod(0o600)
try:
    wrong = Cipher(
        algorithms.AES(replacement_key.read_bytes()), modes.GCM(nonce, encryptor.tag)
    ).decryptor()
    with object_file.open("rb") as source:
        while block := source.read(1024 * 1024):
            wrong.update(block)
    wrong.finalize()
    report["wrongKeyRejected"] = False
except InvalidTag:
    report["wrongKeyRejected"] = True

replacement_nonce = os.urandom(12)
old_reader = Cipher(
    algorithms.AES(key_file.read_bytes()), modes.GCM(nonce, encryptor.tag)
).decryptor()
new_writer = Cipher(
    algorithms.AES(replacement_key.read_bytes()), modes.GCM(replacement_nonce)
).encryptor()
rotated_object = objects / "base-and-wal-v2.aes-gcm"
with object_file.open("rb") as source, rotated_object.open("wb") as output:
    while block := source.read(1024 * 1024):
        output.write(new_writer.update(old_reader.update(block)))
    output.write(new_writer.update(old_reader.finalize()))
    output.write(new_writer.finalize())
rotated_reader = Cipher(
    algorithms.AES(replacement_key.read_bytes()),
    modes.GCM(replacement_nonce, new_writer.tag),
).decryptor()
rotated_hash = hashlib.sha256()
with rotated_object.open("rb") as source:
    while block := source.read(1024 * 1024):
        rotated_hash.update(rotated_reader.update(block))
    rotated_hash.update(rotated_reader.finalize())
report["rotatedKeyRestoresIdenticalBytes"] = (
    rotated_hash.hexdigest() == plaintext_hash.hexdigest()
)
report["rotatedObject"] = {
    "nonce": replacement_nonce.hex(),
    "tag": new_writer.tag.hex(),
    "keyReference": "backup-key-v2; held outside object storage",
}

restore_volume = ROOT / "pg-restore-volume"
restore_volume.mkdir()
restore_disk = ROOT / "pg-restore.ext4"
with restore_disk.open("wb") as output:
    output.truncate(4 * 1024**3)
restore_key = ROOT / "secrets/pg-restore-volume.key"
restore_key.write_bytes(os.urandom(64))
restore_key.chmod(0o600)
restore_loop = run(
    "restoreLoopDevice", ["losetup", "--find", "--show", str(restore_disk)]
).stdout.strip()
run(
    "formatRestoreEncryption",
    [
        "cryptsetup",
        "luksFormat",
        "--type",
        "luks2",
        "--batch-mode",
        "--key-file",
        str(restore_key),
        restore_loop,
    ],
)
run(
    "openRestoreEncryption",
    [
        "cryptsetup",
        "open",
        "--key-file",
        str(restore_key),
        restore_loop,
        "nmt-poc-restore-20261116",
    ],
)
restore_device = "/dev/mapper/nmt-poc-restore-20261116"
run("formatDisposableRestore", ["mkfs.ext4", "-q", "-F", "-m", "0", restore_device])
run("mountDisposableRestore", ["mount", restore_device, str(restore_volume)])
report["restoreEncryption"] = (
    "Separate LUKS2/ext4 disposable target; separately held volume key"
)

for label, timestamp, expected in [
    ("beforeB", target_before, "A"),
    ("afterB", target_after, "A,B"),
]:
    target = restore_volume / label
    target.mkdir()
    shutil.copytree(restore / "backups/base", target / "pgdata", symlinks=True)
    shutil.copytree(restore / "backups/tablespace", target / "customer", symlinks=True)
    (target / "socket").mkdir()
    tablespaces = target / "pgdata/pg_tblspc"
    for link in tablespaces.iterdir():
        assert link.is_symlink()
        link.unlink()
        link.symlink_to("/volume/customer")
    for path in [target, *target.rglob("*")]:
        os.chown(path, 999, 999, follow_symlinks=False)
    (target / "pgdata/recovery.signal").touch()
    configuration = (ROOT / "pg-config/postgresql.conf").read_text()
    configuration += (
        "\narchive_mode=off\nrestore_command='cp /archive/%f %p'\nrecovery_target_time='"
        + timestamp
        + "'\nrecovery_target_action='promote'\n"
    )
    (target / "postgresql.conf").write_text(configuration)
    identifier = "nmt-poc-pitr-" + label.lower()
    run(
        "startRestore-" + label,
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=bind,src=" + str(target) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(restore / "archive")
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
        required=False,
    )
    outcome = None
    for attempt in range(40):
        outcome = sql(
            "restoreResult-" + label,
            "SELECT string_agg(marker,',' ORDER BY marker) FROM poc_timeline;",
            identifier=identifier,
            required=False,
        )
        if outcome.returncode == 0:
            break
        time.sleep(0.25)
    report["cases"]["verifyTarget-" + label] = {
        "expected": expected,
        "observed": outcome.stdout.strip(),
        "passed": outcome.returncode == 0 and outcome.stdout.strip() == expected,
    }
    execute(
        "stopRestore-" + label,
        [
            "/usr/lib/postgresql/18/bin/pg_ctl",
            "-D",
            "/volume/pgdata",
            "-m",
            "fast",
            "-w",
            "stop",
        ],
        identifier=identifier,
        required=False,
    )
    run(
        "deleteRestoreTask-" + label,
        CTR + ["tasks", "delete", "--force", identifier],
        required=False,
    )
    run(
        "deleteRestoreContainer-" + label,
        CTR + ["containers", "delete", identifier],
        required=False,
    )
    save()

print(
    json.dumps(
        {
            "targets": report["targets"],
            "encryptedBackup": report["encryptedBackup"],
            "authenticatedDecryption": report["authenticatedDecryption"],
            "wrongKeyRejected": report["wrongKeyRejected"],
            "rotatedKeyRestoresIdenticalBytes": report[
                "rotatedKeyRestoresIdenticalBytes"
            ],
            "results": {
                name: value
                for name, value in report["cases"].items()
                if name.startswith("verifyTarget")
            },
            "restoreEncryption": report["restoreEncryption"],
        }
    )
)
