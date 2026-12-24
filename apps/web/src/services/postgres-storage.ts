import "server-only";
import { lstat, readFile, statfs } from "node:fs/promises";
import type { Client } from "pg";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import type { Execution } from "@repo/database/schema";
import * as Schema from "effect/Schema";
import { catalog } from "./platform-catalog";

const {
  databaseProtectedReserveWarningPercent: warning,
  databaseProtectedReserveSuspendPercent: suspend,
} = catalog.admissionDefaults;

// The broker meters the entire dedicated volume including WAL, catalogs,
// temporary files and recovery state. Only the SQL data charge is deducted.
export type PostgresVolume = {
  volumeId: string;
  usedBytes: () => Promise<number>;
};

// Called only by the private broker after matching the signed start grant.
// Use the mount root, since statfs under base/5 reports the project quota.
export function mountedPostgresVolume(
  command: ExecutionCommand,
): PostgresVolume & { data: string } {
  const directory = `/var/lib/nmt/capacity/checks/${command.executionId}`;
  const root = directory + "/fs/data";
  return {
    volumeId: command.volumeId,
    data: root + "/pgdata",
    async usedBytes() {
      const owner = await readFile(directory + "/owner", "utf8");
      const parent = await lstat(directory + "/fs");
      const mount = await lstat(root);
      if (
        owner !== command.volumeId ||
        !mount.isDirectory() ||
        mount.dev === parent.dev
      )
        throw new Error("Unconfirmed PostgreSQL volume");
      const disk = await statfs(root, { bigint: true });
      return Number((disk.blocks - disk.bfree) * disk.bsize);
    },
  };
}

const bytes = Schema.decodeUnknownSync(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
);

// Installation and reattachment must agree on which statements and tables
// are covered. These are fixed SQL fragments, never customer input.
const guardedCommands = `
  'CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO', 'CREATE INDEX',
  'CREATE MATERIALIZED VIEW', 'REFRESH MATERIALIZED VIEW', 'CREATE SEQUENCE',
  'ALTER TABLE', 'ALTER INDEX', 'REINDEX', 'DROP TRIGGER', 'ALTER TRIGGER', 'CREATE TRIGGER'`;

const unguardedTables = `
  SELECT FROM pg_catalog.pg_class c
  WHERE c.relowner = 'nmt_consumer'::regrole AND c.relkind IN ('r','p')
    AND (
      SELECT count(*) FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = c.oid AND t.tgname IN ('nmt_before','nmt_after')
        AND t.tgfoid = 'nmt_control.guard_write()'::regprocedure
        AND t.tgenabled = 'O'
    ) <> 2`;

export async function verifyStorageGuard(
  admin: Client,
  command: ExecutionCommand,
) {
  const marker = await admin.query(
    `SELECT 1 FROM nmt_control.identity
     WHERE volume = $1 AND data_limit = $2
       AND EXISTS (
         SELECT FROM pg_catalog.pg_event_trigger
         WHERE evtname = 'nmt_storage' AND evtevent = 'ddl_command_end'
           AND evtenabled = 'O' AND evtfoid = 'nmt_control.guard_ddl()'::regprocedure
           AND evttags @> ARRAY[${guardedCommands}]
       )
       AND NOT EXISTS (${unguardedTables})`,
    [command.volumeId, command.storageBytes],
  );
  if (marker.rowCount !== 1) throw new Error("Unverified PostgreSQL storage");
}

// Reject growth in SQL as well as at the volume boundary. An error after a
// statement rolls back rows but can leave allocated pages, so these checks
// alone cannot isolate recovery space. The kernel must bound allocation too.
export async function installStorageGuard(admin: Client) {
  await admin.query(`
    -- Large objects live in a system catalog outside the relation budget.
    REVOKE EXECUTE ON FUNCTION lo_create(oid), lo_creat(integer),
      lo_from_bytea(oid,bytea) FROM PUBLIC;

    -- This dedicated cluster has one accessible database, no extra tablespaces
    -- and no temporary tables. Count allocated forks and segments once, even
    -- for a table that another transaction has not committed. Exclude initdb
    -- relations (FirstNormalObjectId is 16384) and the protected marker.
    CREATE FUNCTION nmt_control.data_bytes() RETURNS bigint LANGUAGE sql
    SET search_path = pg_catalog, pg_temp AS $$
      WITH files AS (
        SELECT name, substring(name FROM '^([0-9]+)')::bigint AS node
        FROM pg_ls_dir('base/5') name
      )
      SELECT coalesce(sum((pg_stat_file('base/5/' || name, true)).size), 0)::bigint
      FROM files
      WHERE node >= 16384 AND node NOT IN (
        SELECT relfilenode::bigint FROM pg_class
        WHERE relnamespace = 'nmt_control'::regnamespace
      )
    $$;

    CREATE FUNCTION nmt_control.check_space(before_write boolean) RETURNS void
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      capacity bigint;
      used bigint;
    BEGIN
      SELECT data_limit INTO STRICT capacity FROM nmt_control.identity;
      used := nmt_control.data_bytes();
      IF (before_write AND used >= capacity) OR used > ((capacity + 8191) / 8192) * 8192 THEN
        RAISE EXCEPTION 'Database data limit reached' USING ERRCODE = '53100';
      END IF;
    END $$;

    CREATE FUNCTION nmt_control.guard_write() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    BEGIN
      PERFORM nmt_control.check_space(TG_WHEN = 'BEFORE');
      RETURN NULL;
    END $$;

    CREATE FUNCTION nmt_control.guard_ddl() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DECLARE
      relation regclass;
    BEGIN
      IF session_user <> 'nmt_consumer' THEN RETURN; END IF;
      IF TG_TAG IN ('ALTER TABLE', 'DROP TRIGGER', 'ALTER TRIGGER', 'CREATE TRIGGER') THEN
        IF EXISTS (
          ${unguardedTables}
          -- During installation CREATE TRIGGER runs once for each guard.
          AND (TG_TAG <> 'CREATE TRIGGER' OR EXISTS (
            SELECT FROM pg_trigger t WHERE t.tgrelid = c.oid
              AND t.tgname IN ('nmt_before','nmt_after')
              AND t.tgfoid <> 'nmt_control.guard_write()'::regprocedure
          ))
        ) THEN
          RAISE EXCEPTION 'Storage checks are required' USING ERRCODE = '42501';
        END IF;
      END IF;
      PERFORM nmt_control.check_space(false);
      FOR relation IN
        SELECT DISTINCT c.oid::regclass
        FROM pg_event_trigger_ddl_commands() d JOIN pg_class c ON c.oid = d.objid
        WHERE d.classid = 'pg_class'::regclass AND c.relkind IN ('r','p')
          AND d.command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
          AND c.relowner = 'nmt_consumer'::regrole
      LOOP
        EXECUTE format('CREATE TRIGGER nmt_before BEFORE INSERT OR UPDATE ON %s
          FOR EACH STATEMENT EXECUTE FUNCTION nmt_control.guard_write()', relation);
        EXECUTE format('CREATE TRIGGER nmt_after AFTER INSERT OR UPDATE ON %s
          FOR EACH STATEMENT EXECUTE FUNCTION nmt_control.guard_write()', relation);
      END LOOP;
    END $$;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nmt_control FROM PUBLIC;
    CREATE EVENT TRIGGER nmt_storage ON ddl_command_end
      WHEN TAG IN (${guardedCommands})
      EXECUTE FUNCTION nmt_control.guard_ddl();
  `);
}

export async function measureStorage(
  admin: Client,
  command: ExecutionCommand,
  volume: PostgresVolume,
): Promise<NonNullable<Execution["postgresStorage"]>> {
  if (!command.postgres || volume.volumeId !== command.volumeId)
    throw new Error("Wrong volume");
  const reserve = command.postgres.protectedBytes;
  const result = await admin.query(`SELECT nmt_control.data_bytes() AS bytes,
    floor(extract(epoch from statement_timestamp()) * 1000) AS measured,
    has_database_privilege('nmt_consumer','postgres','CONNECT') AS connected`);
  const dataBytes = bytes(Number(result.rows[0].bytes));
  const totalBytes = bytes(await volume.usedBytes());
  const protectedBytes = bytes(totalBytes - dataBytes);
  const paused = !result.rows[0].connected;
  const low = protectedBytes * 100 >= reserve * warning;
  const stop = protectedBytes * 100 >= reserve * suspend || (paused && low);

  // Fence locally before waiting for the control plane. Revocation alone
  // leaves long-running statements and open transactions alive.
  if (stop) {
    if (!paused)
      await admin.query(
        "REVOKE CONNECT ON DATABASE postgres FROM nmt_consumer",
      );
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE usename='nmt_consumer' AND datname='postgres'`);
  } else if (paused) {
    await admin.query("GRANT CONNECT ON DATABASE postgres TO nmt_consumer");
  }
  return {
    dataBytes,
    protectedBytes,
    pressure: stop ? "suspended" : low ? "warning" : "normal",
    observedAt: bytes(Number(result.rows[0].measured)),
  };
}
