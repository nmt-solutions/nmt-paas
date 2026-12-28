import json
import os
import pathlib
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
report = {"cases": {}, "storageSamples": []}


def save():
    (ROOT / "evidence/postgres-storage.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def sql(name, query, customer=False, timeout=160):
    filename = VOLUME / "poc" / (name + ".sql")
    filename.write_text(query)
    os.chown(filename, 999, 999)
    arguments = [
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
        "-f",
        "/volume/poc/" + filename.name,
    ]
    if customer:
        arguments = [
            "/usr/bin/env",
            "PGPASSFILE=/volume/poc/customer.pgpass",
            "/usr/bin/psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-At",
            "-h",
            "127.0.0.1",
            "-U",
            "poc_customer",
            "-d",
            "postgres",
            "-f",
            "/volume/poc/" + filename.name,
        ]
    started = time.monotonic()
    result = subprocess.run(
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "pg-storage-" + str(time.time_ns()),
            "nmt-poc-pg-main",
        ]
        + arguments,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "seconds": round(time.monotonic() - started, 3),
        "stdout": result.stdout[-5000:],
        "stderr": result.stderr[-3000:],
    }
    filename.unlink()
    save()
    return result


sql(
    "tempFileLimit",
    "SET work_mem='64kB'; SELECT sum(length(payload)) FROM (SELECT repeat(md5(i::text),8) AS payload FROM generate_series(1,1000000) i ORDER BY payload OFFSET 0) sorted;",
    customer=True,
)
sql(
    "createQuotaTable",
    "CREATE TABLE quota_fill (id integer PRIMARY KEY, payload text); ALTER TABLE quota_fill ALTER COLUMN payload SET STORAGE EXTERNAL;",
    customer=True,
)
for batch in range(60):
    first = batch * 20 + 1
    result = sql(
        "fillBatch" + str(batch),
        "INSERT INTO quota_fill SELECT i,repeat(md5(i::text),32768) FROM generate_series("
        + str(first)
        + ","
        + str(first + 19)
        + ") i;",
        customer=True,
    )
    measured = sql(
        "measureBatch" + str(batch),
        "SELECT sum(pg_total_relation_size(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='poc_customer' AND c.relkind IN ('r','m');",
    )
    wal_bytes = sum(
        path.stat().st_size
        for path in (VOLUME / "pgdata/pg_wal").iterdir()
        if path.is_file()
    )
    report["storageSamples"].append(
        {
            "batch": batch,
            "countedRelationBytes": measured.stdout.strip(),
            "walBytes": wal_bytes,
            "insertExit": result.returncode,
        }
    )
    save()
    if result.returncode:
        break
    if batch % 5 == 4:
        sql("checkpoint" + str(batch), "CHECKPOINT;")
    if wal_bytes > 1800000000:
        report["safetyStop"] = (
            "WAL exceeded the bounded POC threshold; no further writes attempted"
        )
        break
sql(
    "quotaRecoveryAdministration",
    "SELECT count(*) FROM poc_customer.records; SELECT * FROM poc_durability_marker; CHECKPOINT;",
)
quota = subprocess.run(
    ["repquota", "-P", str(VOLUME)], capture_output=True, text=True, check=False
)
report["projectQuota"] = {
    "exit": quota.returncode,
    "stdout": quota.stdout,
    "stderr": quota.stderr,
}
sql(
    "proveTablespaceEscape",
    "INSERT INTO escape_default SELECT i FROM generate_series(1,1000) i; SELECT pg_relation_filepath('escape_default') AS escaped_path; SELECT pg_relation_size('escape_default') AS escaped_bytes;",
    customer=True,
)
sql("releaseFill", "DROP TABLE quota_fill; DROP TABLE escape_default;", customer=True)
sql("checkpointAfterRelease", "CHECKPOINT; SELECT pg_switch_wal();")
save()
print(
    json.dumps(
        {
            "tempFileLimit": report["cases"]["tempFileLimit"],
            "lastSamples": report["storageSamples"][-3:],
            "quota": report["projectQuota"],
            "escape": report["cases"]["proveTablespaceEscape"],
            "administration": report["cases"]["quotaRecoveryAdministration"],
        }
    )
)
