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
report = {
    "cases": {},
    "correction": "Force archival in a separate SQL invocation after the sentinel transaction committed.",
}


def run(name, command):
    result = subprocess.run(
        command, capture_output=True, text=True, timeout=60, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "stdout": result.stdout[-6000:],
        "stderr": result.stderr[-2000:],
    }
    (ROOT / "evidence/pitr-commit-archive-fix.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    return result


def execute(name, command, identifier="nmt-poc-pg-main"):
    return run(
        name,
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "pitr-commit-" + str(time.time_ns()),
            identifier,
        ]
        + command,
    )


execute(
    "archiveAfterCommit",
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
        "SELECT pg_switch_wal();",
    ],
)
for attempt in range(40):
    if not list((VOLUME / "pgdata/pg_wal/archive_status").glob("*.ready")):
        break
    time.sleep(0.25)
source = VOLUME / "restore-fixture"
for archive in (VOLUME / "archive").iterdir():
    if archive.is_file() and not (source / "archive" / archive.name).exists():
        shutil.copy2(archive, source / "archive" / archive.name)
for archive in (source / "archive").iterdir():
    if archive.is_file():
        os.chown(archive, 999, 999)

old = json.loads((ROOT / "evidence/postgres-recovery.json").read_text())
target = ROOT / "pg-restore-volume/afterB-owned-wal"
target.mkdir()
shutil.copytree(source / "backups/base", target / "pgdata", symlinks=True)
shutil.copytree(source / "backups/tablespace", target / "customer", symlinks=True)
for name in ["socket", "log"]:
    (target / name).mkdir()
for link in (target / "pgdata/pg_tblspc").iterdir():
    link.unlink()
    link.symlink_to("/volume/customer")
for path in [target, *target.rglob("*")]:
    os.chown(path, 999, 999, follow_symlinks=False)
(target / "pgdata/recovery.signal").touch()
configuration = (ROOT / "pg-config/postgresql.conf").read_text()
configuration += (
    "\narchive_mode=off\nrestore_command='cp /archive/%f %p'\nrecovery_target_time='"
    + old["targets"]["afterB"]
    + "'\nrecovery_target_action='promote'\nlogging_collector=on\nlog_directory='/volume/log'\nlog_filename='recovery.log'\n"
)
(target / "postgresql.conf").write_text(configuration)
identifier = "nmt-poc-pitr-owned-wal"
run(
    "start",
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
        "type=bind,src=" + str(source / "archive") + ",dst=/archive,options=rbind:ro",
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
for attempt in range(40):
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
    )
    if result.returncode == 0:
        break
    time.sleep(0.25)
report["targetResult"] = {
    "expected": "A,B",
    "observed": result.stdout.strip(),
    "passed": result.returncode == 0 and result.stdout.strip() == "A,B",
}
log = target / "log/recovery.log"
report["postgresLog"] = (
    log.read_text()[-7000:] if log.exists() else "No collector log created"
)
execute(
    "stop",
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
)
run("deleteTask", CTR + ["tasks", "delete", "--force", identifier])
run("deleteContainer", CTR + ["containers", "delete", identifier])
(ROOT / "evidence/pitr-owned-wal.json").write_text(json.dumps(report, indent=2) + "\n")
print(
    json.dumps(
        {"targetResult": report["targetResult"], "postgresLog": report["postgresLog"]}
    )
)
