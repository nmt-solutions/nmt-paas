"""P09 SQL regression for a fresh customer database. Never opens a listener."""

import argparse
import json
import os
import re
import secrets
import subprocess
import tempfile
from pathlib import Path


def run(binary, args, sql=""):
    result = subprocess.run(
        [binary, *args],
        check=False,
        input=sql,
        text=True,
        capture_output=True,
        timeout=60,
        env={**os.environ, "LC_ALL": "C"},
    )
    if result.returncode or re.search(r"(ERROR|FATAL|PANIC):", result.stderr):
        raise RuntimeError(result.stderr[-1500:])
    return result.stdout


def check_database(sql, database, expected_root):
    # Test ordinary placement without relying on a mutable role preference.
    output = sql(
        database,
        """
CREATE SCHEMA customer AUTHORIZATION poc_customer;
SET ROLE poc_customer;
CREATE TABLE customer.records (id int PRIMARY KEY, payload text);
ALTER TABLE customer.records ALTER COLUMN payload SET STORAGE EXTERNAL;
INSERT INTO customer.records VALUES (1, repeat('NMT', 8192));
RESET ROLE;
SELECT 'HEAP=' || pg_relation_filepath('customer.records');
SELECT 'INDEX=' || pg_relation_filepath('customer.records_pkey');
SELECT 'TOAST=' || pg_relation_filepath(reltoastrelid) FROM pg_class WHERE oid = 'customer.records'::regclass;
SELECT 'DEFAULT=' || spcname FROM pg_database JOIN pg_tablespace ON dattablespace = pg_tablespace.oid WHERE datname = current_database();
SELECT 'SPACE_OID=' || oid FROM pg_tablespace WHERE spcname = 'poc_customer_space';
SELECT 'PROTECTED_CREATE=' || has_tablespace_privilege('poc_customer', 'pg_default', 'CREATE');
""",
    )
    values = dict(
        re.findall(
            r"(HEAP|INDEX|TOAST|DEFAULT|SPACE_OID|PROTECTED_CREATE)=([\w/.-]+)", output
        )
    )
    if values.get("PROTECTED_CREATE") != "false":
        raise RuntimeError("Expected no explicit CREATE grant on pg_default")
    if values.get("DEFAULT") != expected_root:
        raise RuntimeError("Unexpected database tablespace")

    prefix = (
        "base/"
        if expected_root == "pg_default"
        else f"pg_tblspc/{values['SPACE_OID']}/"
    )
    for name in ("HEAP", "INDEX", "TOAST"):
        if not values[name].startswith(prefix):
            raise RuntimeError(f"{name} used an unexpected storage path")
    return values


def compare_layouts(bindir, directory):
    suffix = ".exe" if os.name == "nt" else ""
    server = bindir / ("postgres" + suffix)
    version = run(server, ["--version"]).strip()
    if not version.endswith(" 18.6"):
        raise RuntimeError(f"Expected the pinned PostgreSQL 18.6, got {version}")

    cluster = directory / "cluster"
    storage = directory / "tablespace"
    storage.mkdir()
    password = directory / "init"
    password.write_bytes(secrets.token_hex(36).encode() + b"\n")
    run(
        bindir / ("initdb" + suffix),
        [
            "-D",
            cluster,
            "--auth=scram-sha-256",
            "-U",
            "nmt_admin",
            "--pwfile",
            password,
            "--no-locale",
            "--encoding=UTF8",
        ],
    )
    password.unlink()

    def sql(database, statements):
        return run(
            server,
            ["--single", "-D", cluster, "-c", "exit_on_error=on", database],
            statements.strip() + "\n",
        )

    location = storage.as_posix().replace("'", "''")
    sql(
        "postgres",
        f"""
CREATE TABLESPACE poc_customer_space LOCATION '{location}';
CREATE ROLE poc_customer;
REVOKE CREATE ON TABLESPACE pg_default FROM PUBLIC;
GRANT CREATE ON TABLESPACE poc_customer_space TO poc_customer;
CREATE DATABASE control TEMPLATE template0;
CREATE DATABASE candidate TEMPLATE template0 TABLESPACE poc_customer_space;
""",
    )
    return {
        "version": version,
        "scope": "Offline SQL placement only. No host, quota or activation acceptance.",
        "control": check_database(sql, "control", "pg_default"),
        "candidate": check_database(sql, "candidate", "poc_customer_space"),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("bindir", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="nmt-p09-") as temp:
        result = compare_layouts(args.bindir.resolve(), Path(temp))
    print(json.dumps(result, indent=2))
