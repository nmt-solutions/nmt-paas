import json
import os
import pathlib
import shutil
import subprocess
import sys
import threading
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

VOLUME = ROOT / "pg-volume"
IDENTIFIER = "nmt-poc-pg-pressure"
ARCHIVE = ROOT / "pg-archive-volume"
report = {
    "cases": {},
    "walSamples": [],
    "guardEvents": [],
    "protectedReserveBytes": 2147483648,
}
guard_finished = threading.Event()
guard_stop = threading.Event()


def save():
    (ROOT / "evidence/postgres-pressure.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def run(name, arguments, required=True, timeout=120):
    result = command(arguments, timeout=timeout)
    report["cases"][name] = result
    save()
    if required and result["exit"]:
        raise RuntimeError(name + " failed")
    return result


def execute(name, arguments, required=True):
    return run(
        name,
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "pg-pressure-" + str(time.time_ns()),
            IDENTIFIER,
        ]
        + arguments,
        required,
    )


def sql(name, queries, required=True):
    arguments = [
        "/usr/bin/psql",
        "-X",
        "-At",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        "/volume/socket",
        "-U",
        "nmt_admin",
        "-d",
        "postgres",
    ]
    for query in queries:
        arguments += ["-c", query]
    return execute(name, arguments, required)


def wal_bytes():
    return sum(
        path.stat().st_size
        for path in (VOLUME / "pgdata/pg_wal").iterdir()
        if path.is_file()
    )


def start():
    run(
        "startDatabase",
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=bind,src=" + str(VOLUME) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src=" + str(ARCHIVE / "wal") + ",dst=/archive,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(ROOT / "pg-pressure-config")
            + ",dst=/configuration,options=rbind:ro",
            "--mount",
            "type=cgroup2,src=cgroup,dst=/sys/fs/cgroup,options=ro:nosuid:nodev:noexec",
            "--memory-limit",
            "1000001536",
            "--cpu-quota",
            "25000",
            "--cpu-period",
            "100000",
            "--user",
            "999:999",
            "docker.io/library/postgres:18.6-bookworm",
            IDENTIFIER,
            "/usr/lib/postgresql/18/bin/postgres",
            "-D",
            "/volume/pgdata",
            "-c",
            "config_file=/configuration/postgresql.conf",
        ],
    )
    for attempt in range(30):
        if sql("ready", ["SELECT 1;"], required=False)["exit"] == 0:
            return
        time.sleep(0.2)
    raise RuntimeError("PostgreSQL did not become ready")


key = ROOT / "secrets/pg-archive-volume.key"
assert not key.exists()
key.write_bytes(os.urandom(64))
key.chmod(0o600)
disk = ROOT / "pg-archive.luks"
with disk.open("wb") as output:
    output.truncate(8 * 1024**3)
loop = run("archiveLoop", ["losetup", "--find", "--show", str(disk)])["stdout"].strip()
run(
    "formatArchiveEncryption",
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
    "openArchiveEncryption",
    ["cryptsetup", "open", "--key-file", str(key), loop, "nmt-poc-archive-20261116"],
)
run(
    "formatArchiveFilesystem",
    ["mkfs.ext4", "-q", "-F", "-m", "0", "/dev/mapper/nmt-poc-archive-20261116"],
)
ARCHIVE.mkdir()
run("mountArchive", ["mount", "/dev/mapper/nmt-poc-archive-20261116", str(ARCHIVE)])
(ARCHIVE / "wal").mkdir(mode=0o700)
os.chown(ARCHIVE / "wal", 999, 999)
# Preserve the original archive. This separate encrypted filesystem prevents
# archive-outage testing from competing with the live database's reserve.
for source in (VOLUME / "archive").iterdir():
    if source.is_file():
        shutil.copy2(source, ARCHIVE / "wal" / source.name)
        os.chown(ARCHIVE / "wal" / source.name, 999, 999)

configuration = ROOT / "pg-pressure-config"
configuration.mkdir()
config = (
    (ROOT / "pg-config/postgresql.conf")
    .read_text()
    .replace("/volume/archive/%f", "/archive/%f")
)
(configuration / "postgresql.conf").write_text(config)

try:
    start()
    leaf = pathlib.Path("/sys/fs/cgroup/nmt-poc-20261116") / IDENTIFIER
    (leaf / "memory.max").write_text(str(1000001536 + 1073741824))
    (leaf / "cpu.max").write_text("50000 100000")
    customer = [
        "/usr/bin/env",
        "PGPASSFILE=/volume/poc/customer.pgpass",
        "/usr/lib/postgresql/18/bin/pgbench",
        "-h",
        "127.0.0.1",
        "-U",
        "poc_customer",
    ]
    execute("initializePgbench", customer + ["-i", "-s", "1", "postgres"])
    bench_arguments = (
        CTR
        + ["tasks", "exec", "--exec-id", "pg-pressure-bench", IDENTIFIER]
        + customer
        + ["-c", "4", "-j", "2", "-T", "10", "-n", "postgres"]
    )
    bench = subprocess.Popen(
        bench_arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    peaks = []
    while bench.poll() is None:
        peaks.append(int((leaf / "memory.current").read_text()))
        time.sleep(0.1)
    output, error = bench.communicate()
    report["cases"]["pgbench"] = {
        "exit": bench.returncode,
        "stdout": output,
        "stderr": error,
    }
    report["measuredWholeSandboxPeakBytes"] = max(peaks)
    report["hostCpuStat"] = (leaf / "cpu.stat").read_text()
    execute(
        "guestPeaksAndLimits",
        [
            "/bin/sh",
            "-c",
            "cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max /sys/fs/cgroup/cpu.stat",
        ],
    )
    sql(
        "configureArchiveOutage",
        [
            "ALTER SYSTEM SET archive_command='false';",
            "SELECT pg_reload_conf();",
            "CREATE TABLE poc_wal_pressure (id integer PRIMARY KEY, value text);",
        ],
    )

    def guard():
        warned = False
        while not guard_stop.is_set():
            used = wal_bytes()
            if used >= report["protectedReserveBytes"] * 0.70 and not warned:
                report["guardEvents"].append(
                    {
                        "event": "warning",
                        "usedBytes": used,
                        "fraction": used / report["protectedReserveBytes"],
                    }
                )
                warned = True
            if used >= report["protectedReserveBytes"] * 0.85:
                report["guardEvents"].append(
                    {
                        "event": "suspend-compute",
                        "usedBytes": used,
                        "fraction": used / report["protectedReserveBytes"],
                    }
                )
                run(
                    "guardStopsCompute",
                    CTR + ["tasks", "kill", "--signal", "SIGINT", IDENTIFIER],
                    required=False,
                )
                guard_finished.set()
                return
            time.sleep(0.1)

    watcher = threading.Thread(target=guard, daemon=True)
    watcher.start()
    for index in range(160):
        if guard_finished.is_set():
            break
        result = sql(
            "walProducer-" + str(index),
            [
                "INSERT INTO poc_wal_pressure VALUES ("
                + str(index)
                + ",repeat('w',4096));",
                "SELECT pg_switch_wal();",
            ],
            required=False,
        )
        used = wal_bytes()
        report["walSamples"].append(
            {"iteration": index, "walBytes": used, "sqlExit": result["exit"]}
        )
        save()
        if result["exit"] or used > report["protectedReserveBytes"] * 0.95:
            break
    guard_stop.set()
    watcher.join(timeout=5)
    report["walExceededCheckpointTarget"] = (
        max(row["walBytes"] for row in report["walSamples"]) > 256 * 1024**2
    )
    report["protectedReserveStayedBelowExhaustion"] = (
        wal_bytes() < report["protectedReserveBytes"]
    )
    report["cleanupBeforeRestart"] = remove_container(IDENTIFIER)
    auto = VOLUME / "pgdata/postgresql.auto.conf"
    auto.write_text(
        "\n".join(
            line
            for line in auto.read_text().splitlines()
            if not line.startswith("archive_command")
        )
        + "\n"
    )
    IDENTIFIER = "nmt-poc-pg-pressure-recovered"
    start()
    sql(
        "recoveredAfterArchivePressure",
        [
            "SELECT id,value FROM poc_durability_marker ORDER BY id;",
            "SELECT count(*) FROM poc_customer.records;",
            "CHECKPOINT;",
        ],
    )
    report["guardScope"] = (
        "Standalone 100 ms host-side guard under a bounded 16 MiB segment-switch producer; not a completed production quota monitor or proof against unrestricted SQL/write rates. Logical customer quota escape remains a failed gate."
    )
finally:
    guard_stop.set()
    report["finalCleanup"] = remove_container(IDENTIFIER)
    save()

print(
    json.dumps(
        {
            key: value
            for key, value in report.items()
            if key not in ["cases", "walSamples"]
        }
    )
)
