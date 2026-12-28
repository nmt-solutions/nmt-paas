import json
import math
import os
import pathlib
import subprocess
import time

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
CTR = [
    str(ROOT / "bin/ctr"),
    "--address",
    "/run/nmt-poc-20261116/containerd.sock",
    "--namespace",
    "nmt-poc-20261116",
]
CONFIG = "/opt/kata/share/defaults/kata-containers/runtime-rs/configuration-qemu-runtime-rs.toml"
report = {
    "commands": {},
    "transport": "dedicated LUKS2/ext4 filesystem exposed by virtio-fs; local WAL archive",
}


def run(label, arguments, timeout=120, required=True):
    result = subprocess.run(
        arguments, capture_output=True, text=True, timeout=timeout, check=False
    )
    report["commands"][label] = {
        "exit": result.returncode,
        "stdout": result.stdout[-10000:],
        "stderr": result.stderr[-3000:],
    }
    (ROOT / "evidence/postgres-setup.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    if required and result.returncode:
        print(json.dumps({label: report["commands"][label]}))
        raise RuntimeError(label + " failed")
    return result


secrets = ROOT / "secrets"
secrets.mkdir(exist_ok=True, mode=0o700)
key = secrets / "pg-volume.key"
assert not key.exists(), "Do not overwrite an existing volume key"
key.write_bytes(os.urandom(64))
key.chmod(0o600)
disk = ROOT / "pg-volume.luks"
assert not disk.exists()
with disk.open("wb") as output:
    output.truncate(6 * 1024**3)
disk.chmod(0o600)
loop = run("loopDevice", ["losetup", "--find", "--show", str(disk)]).stdout.strip()
report["ownedLoopDevice"] = loop
run(
    "luksFormat",
    [
        "cryptsetup",
        "luksFormat",
        "--type",
        "luks2",
        "--batch-mode",
        "--key-file",
        str(key),
        loop,
    ],
)
run(
    "luksOpen",
    ["cryptsetup", "open", "--key-file", str(key), loop, "nmt-poc-pg-20261116"],
)
device = "/dev/mapper/nmt-poc-pg-20261116"
run(
    "formatOwnedVolume",
    [
        "mkfs.ext4",
        "-q",
        "-F",
        "-O",
        "quota,project",
        "-E",
        "quotatype=prjquota",
        "-m",
        "0",
        device,
    ],
)
volume = ROOT / "pg-volume"
volume.mkdir(exist_ok=True)
run("mountOwnedVolume", ["mount", "-o", "prjquota", device, str(volume)])
for name in ["pgdata", "customer", "archive", "socket", "backups"]:
    directory = volume / name
    directory.mkdir(mode=0o700)
    os.chown(directory, 999, 999)
run("projectIdentity", ["chattr", "-p", "1001", "+P", str(volume / "customer")])
run(
    "customerQuota",
    [
        "setquota",
        "-P",
        "1001",
        "0",
        str(math.ceil(1000000000 / 1024)),
        "0",
        "0",
        str(volume),
    ],
)
run("volumeIdentity", ["findmnt", "-n", "-o", "SOURCE,FSTYPE,OPTIONS", str(volume)])
run("cryptoStatus", ["cryptsetup", "status", "nmt-poc-pg-20261116"])

configuration = ROOT / "pg-config"
configuration.mkdir(exist_ok=True)
(configuration / "postgresql.conf").write_text("""
listen_addresses = '127.0.0.1'
unix_socket_directories = '/volume/socket'
shared_buffers = '128MB'
work_mem = '1MB'
maintenance_work_mem = '32MB'
autovacuum_work_mem = '32MB'
autovacuum_max_workers = 1
max_connections = 32
superuser_reserved_connections = 3
reserved_connections = 5
min_wal_size = '80MB'
max_wal_size = '256MB'
temp_file_limit = '64MB'
fsync = on
full_page_writes = on
synchronous_commit = on
password_encryption = 'scram-sha-256'
archive_mode = on
archive_command = 'test ! -f /volume/archive/%f && cp %p /volume/archive/%f'
wal_level = replica
logging_collector = off
log_min_messages = warning
""")


def guest(identifier, command, detach=False):
    return (
        CTR
        + [
            "run",
            "--detach" if detach else "--rm",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=bind,src=" + str(volume) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(configuration)
            + ",dst=/configuration,options=rbind:ro",
            "--mount",
            "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
            "--memory-limit",
            "1000000000",
            "--cpu-quota",
            "25000",
            "--cpu-period",
            "100000",
            "--user",
            "999:999",
            "docker.io/library/postgres:18.6-bookworm",
            identifier,
        ]
        + command
    )


run(
    "initialize",
    guest(
        "nmt-poc-pg-init",
        [
            "/usr/lib/postgresql/18/bin/initdb",
            "-D",
            "/volume/pgdata",
            "--username=nmt_admin",
            "--auth-local=trust",
            "--auth-host=scram-sha-256",
        ],
    ),
)
run(
    "startPostgres",
    guest(
        "nmt-poc-pg-main",
        [
            "/usr/lib/postgresql/18/bin/postgres",
            "-D",
            "/volume/pgdata",
            "-c",
            "config_file=/configuration/postgresql.conf",
        ],
        detach=True,
    ),
)
for attempt in range(30):
    ready = run(
        "ready",
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "pg-ready-" + str(attempt),
            "nmt-poc-pg-main",
            "/usr/lib/postgresql/18/bin/pg_isready",
            "-h",
            "/volume/socket",
            "-U",
            "nmt_admin",
        ],
        required=False,
    )
    if ready.returncode == 0:
        break
    time.sleep(0.5)
assert ready.returncode == 0
run(
    "settings",
    CTR
    + [
        "tasks",
        "exec",
        "--exec-id",
        "pg-settings",
        "nmt-poc-pg-main",
        "/usr/lib/postgresql/18/bin/psql",
        "-h",
        "/volume/socket",
        "-U",
        "nmt_admin",
        "-d",
        "postgres",
        "-X",
        "-c",
        "SELECT name,setting,unit FROM pg_settings WHERE name IN ('server_version','shared_buffers','work_mem','maintenance_work_mem','autovacuum_work_mem','autovacuum_max_workers','max_connections','superuser_reserved_connections','reserved_connections','min_wal_size','max_wal_size','temp_file_limit','fsync','full_page_writes','synchronous_commit') ORDER BY name;",
    ],
)
run(
    "effectiveLimits",
    CTR
    + [
        "tasks",
        "exec",
        "--exec-id",
        "pg-limits",
        "nmt-poc-pg-main",
        "/bin/sh",
        "-c",
        "cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max; cat /proc/sys/kernel/random/boot_id",
    ],
)
print(json.dumps(report))
