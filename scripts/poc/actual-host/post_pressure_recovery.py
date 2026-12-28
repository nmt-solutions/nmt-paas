import json
import sys
import time

sys.path.insert(0, "/var/lib/nmt-poc/20261116-actual-host")
from runtime_helpers import CONFIG, CTR, ROOT, command, remove_container

identifier = "nmt-poc-pg-pressure-recovered"
volume = ROOT / "pg-volume"
report = {
    "scope": "Recovery after the real WAL guard stop; use a fresh execution ID because the stopped runtime left a stale reused-ID state directory",
    "cases": {},
}


def run(name, arguments):
    result = command(arguments)
    report["cases"][name] = result
    (ROOT / "evidence/post-pressure-recovery.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )
    return result


try:
    result = run(
        "startFreshExecution",
        CTR
        + [
            "run",
            "--detach",
            "--runtime",
            "io.containerd.kata.v2",
            "--runtime-config-path",
            CONFIG,
            "--mount",
            "type=bind,src=" + str(volume) + ",dst=/volume,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(ROOT / "pg-archive-volume/wal")
            + ",dst=/archive,options=rbind:rw",
            "--mount",
            "type=bind,src="
            + str(ROOT / "pg-pressure-config")
            + ",dst=/configuration,options=rbind:ro",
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
            "config_file=/configuration/postgresql.conf",
        ],
    )
    assert result["exit"] == 0
    for attempt in range(40):
        result = run(
            "recoveredData",
            CTR
            + [
                "tasks",
                "exec",
                "--exec-id",
                "post-pressure-" + str(time.time_ns()),
                identifier,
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
                "SELECT id,value FROM poc_durability_marker ORDER BY id; SELECT count(*) FROM poc_customer.records;",
            ],
        )
        if result["exit"] == 0:
            break
        time.sleep(0.25)
    report["committedDataRecovered"] = (
        result["exit"] == 0
        and "acknowledged-without-checkpoint" in result["stdout"]
        and "60" in result["stdout"]
    )
    run("requestCleanStop", CTR + ["tasks", "kill", "--signal", "SIGINT", identifier])
finally:
    report["cleanup"] = remove_container(identifier)
    (ROOT / "evidence/post-pressure-recovery.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )

print(json.dumps(report))
