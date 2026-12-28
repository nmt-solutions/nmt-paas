import json
import os
import pathlib
import secrets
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
report = {"cases": {}}
fixtures = VOLUME / "poc"
fixtures.mkdir(exist_ok=True, mode=0o700)
os.chown(fixtures, 999, 999)


def save():
    (ROOT / "evidence/postgres-sql.json").write_text(
        json.dumps(report, indent=2) + "\n"
    )


def exec_args(command):
    return (
        CTR
        + [
            "tasks",
            "exec",
            "--exec-id",
            "poc-sql-" + str(time.time_ns()),
            "nmt-poc-pg-main",
        ]
        + command
    )


def sql(name, query, customer=False, required=True, timeout=90):
    filename = fixtures / (name + ".sql")
    filename.write_text(query)
    filename.chmod(0o600)
    os.chown(filename, 999, 999)
    command = [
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
        "-f",
        "/volume/poc/" + filename.name,
    ]
    if customer:
        command = [
            "/usr/bin/env",
            "PGPASSFILE=/volume/poc/customer.pgpass",
            "/usr/bin/psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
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
        exec_args(command), capture_output=True, text=True, timeout=timeout, check=False
    )
    report["cases"][name] = {
        "exit": result.returncode,
        "seconds": round(time.monotonic() - started, 3),
        "stdout": result.stdout[-16000:],
        "stderr": result.stderr[-3000:],
    }
    filename.unlink()
    save()
    if required and result.returncode:
        print(json.dumps({name: report["cases"][name]}))
        raise RuntimeError(name + " failed")
    return result


password = secrets.token_urlsafe(24)
password_file = fixtures / "customer.pgpass"
password_file.write_text("127.0.0.1:5432:postgres:poc_customer:" + password + "\n")
password_file.chmod(0o600)
os.chown(password_file, 999, 999)
sql(
    "rolesAndTablespace",
    """
CREATE TABLESPACE poc_customer_space LOCATION '/volume/customer';
REVOKE CREATE ON TABLESPACE pg_default FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE ROLE poc_customer LOGIN PASSWORD '"""
    + password
    + """' CONNECTION LIMIT 24;
GRANT CONNECT ON DATABASE postgres TO poc_customer;
GRANT CREATE ON TABLESPACE poc_customer_space TO poc_customer;
CREATE SCHEMA poc_customer AUTHORIZATION poc_customer;
ALTER ROLE poc_customer SET default_tablespace = poc_customer_space;
ALTER ROLE poc_customer SET temp_tablespaces = poc_customer_space;
ALTER ROLE poc_customer SET search_path = poc_customer;
""",
)
del password

sql(
    "migrationAndTransactions",
    """
CREATE TABLE migrations (version integer PRIMARY KEY);
CREATE TABLE records (id integer PRIMARY KEY, payload text NOT NULL);
ALTER TABLE records ALTER COLUMN payload SET STORAGE EXTERNAL;
BEGIN;
INSERT INTO migrations VALUES (1);
INSERT INTO records SELECT id, repeat(md5(id::text), 4096) FROM generate_series(1, 60) AS id;
COMMIT;
BEGIN;
INSERT INTO records VALUES (999, 'must-roll-back');
ROLLBACK;
CREATE INDEX records_payload_prefix ON records ((left(payload, 32)));
SELECT count(*) AS committed_records, bool_and(length(payload) = 131072) AS toast_intact FROM records;
SELECT count(*) = 0 AS rollback_intact FROM records WHERE id = 999;
SELECT pg_total_relation_size('records') AS counted_relation_bytes;
VACUUM (ANALYZE) records;
SELECT count(*) AS records_after_vacuum FROM records;
""",
    customer=True,
)

sql(
    "forbiddenDefaultTablespace",
    "CREATE TABLE escape_default (id int) TABLESPACE pg_default;",
    customer=True,
    required=False,
)
sql(
    "forbiddenSuperuser",
    "ALTER ROLE poc_customer SUPERUSER;",
    customer=True,
    required=False,
)
sql(
    "forbiddenServerFile",
    "COPY (SELECT 'forbidden') TO '/volume/pgdata/customer-escape';",
    customer=True,
    required=False,
)

bad_password = fixtures / "wrong.pgpass"
bad_password.write_text(
    "127.0.0.1:5432:postgres:poc_customer:deliberately-wrong-fixture\n"
)
bad_password.chmod(0o600)
os.chown(bad_password, 999, 999)
wrong = subprocess.run(
    exec_args(
        [
            "/usr/bin/env",
            "PGPASSFILE=/volume/poc/wrong.pgpass",
            "/usr/bin/psql",
            "-h",
            "127.0.0.1",
            "-U",
            "poc_customer",
            "-d",
            "postgres",
            "-c",
            "SELECT 1",
        ]
    ),
    capture_output=True,
    text=True,
    timeout=20,
    check=False,
)
report["cases"]["wrongPassword"] = {
    "exit": wrong.returncode,
    "stdout": wrong.stdout,
    "stderr": wrong.stderr,
}
bad_password.unlink()

sessions = []
for number in range(24):
    sessions.append(
        subprocess.Popen(
            exec_args(
                [
                    "/usr/bin/env",
                    "PGPASSFILE=/volume/poc/customer.pgpass",
                    "/usr/bin/psql",
                    "-h",
                    "127.0.0.1",
                    "-U",
                    "poc_customer",
                    "-d",
                    "postgres",
                    "-c",
                    "SELECT pg_sleep(40)",
                ]
            ),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
    )
time.sleep(3)
sql(
    "reservedAdministration",
    "SELECT count(*) AS customer_connections FROM pg_stat_activity WHERE usename='poc_customer'; SELECT current_user, 2+2 AS admin_still_usable;",
)
sql("connectionExhaustion", "SELECT 'should-be-denied';", customer=True, required=False)
sql(
    "releaseConnections",
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='poc_customer';",
)
for process in sessions:
    process.communicate(timeout=20)
sql("reconnect", "SELECT count(*) AS preserved_records FROM records;", customer=True)
sql(
    "committedDurabilityMarker",
    "CREATE TABLE poc_durability_marker (id integer PRIMARY KEY, value text); INSERT INTO poc_durability_marker VALUES (1, 'acknowledged-before-guest-kill'); CHECKPOINT;",
)
sql(
    "liveMemoryAndDatabase",
    "SELECT pg_database_size('postgres') AS database_size; SELECT name,setting FROM pg_settings WHERE name IN ('fsync','full_page_writes','synchronous_commit','temp_file_limit');",
)
save()
print(json.dumps(report))
