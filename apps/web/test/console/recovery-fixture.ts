import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { managementPostgres } from "../management-postgres";

export async function recoveryFixture(dir: string) {
  const postgres = await managementPostgres();
  const key = randomBytes(32).toString("hex");
  let current = postgres.source;
  const authority = postgres.authority.url;
  let epoch: string;
  let offline: NodeJS.ProcessEnv;
  let publicKey: string;

  async function command(
    env: NodeJS.ProcessEnv,
    action: string,
    nodeId?: string,
  ) {
    const args = [
      "--conditions=react-server",
      "--import",
      "tsx",
      "scripts/control-plane.ts",
      action,
    ];
    if (epoch) args.push(epoch);
    if (nodeId) args.push(nodeId);
    const result = await promisify(execFile)(process.execPath, args, {
      cwd: dir,
      windowsHide: true,
      timeout: 45000,
      env: {
        NODE_ENV: env.NODE_ENV,
        TEMP: dir,
        TMP: dir,
        HOME: dir,
        CONTROL_DATABASE_URL: current.url,
        CONTROL_AUTHORITY_DATABASE_URL: authority,
        CONTROL_RECOVERY_KEY: key,
        ENV_ENCRYPTION_KEY: env.ENV_ENCRYPTION_KEY,
        SERVICE_SECRET_KEY: env.SERVICE_SECRET_KEY,
        RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
        RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
      },
    });
    const outcome = JSON.parse(result.stdout);
    if (outcome.remaining) throw new Error("Unexpected fixture backlog");
    epoch = outcome.epoch;
  }
  async function query(statement: string, values: unknown[] = []) {
    const client = await current.connect();
    try {
      return await client.query(statement, values);
    } finally {
      await client.end();
    }
  }
  return {
    authority: postgres.reader,
    query,
    exec: query,
    get url() {
      return current.url;
    },
    async enroll(env: NodeJS.ProcessEnv, hostKey: string) {
      offline = env;
      publicKey = hostKey;
      await cp(
        "scripts/control-plane.ts",
        join(dir, "scripts/control-plane.ts"),
      );
      await cp(
        "scripts/console-input.mjs",
        join(dir, "scripts/console-input.mjs"),
      );
      await command(env, "enroll");
    },
    snapshot: postgres.snapshot,
    async recover(env: NodeJS.ProcessEnv, whileOffline: () => void) {
      await command(env, "fence");
      await command(env, "seal");
      current = await postgres.restore(epoch);
      whileOffline();
      await command(env, "reconcile");
      await command(env, "reconcile");
      await command(env, "resume");
      env.DEV_DATABASE_URL = current.url;
      env.PROD_DATABASE_URL = current.url;
      // Preserve the sealing secret deliberately to exercise epoch revocation.
    },
    async clearIdleNode() {
      // Independent inventory role. A browser operator has no right to
      // clear this hold or silently republish the old node advertisement.
      const {
        rows: [node],
      } = await query(`SELECT id,revision FROM "WorkloadNodes"
        WHERE "hostId"=repeat('1',64) AND "ownerId"='user_operator'`);
      const review = await postgres.authority.connect();
      try {
        await review.query(
          `INSERT INTO "NodeRecoveryReviews"
          (epoch,"nodeId","hostId","bundleDigest","publicKey",revision,evidence)
          VALUES ($1,$2,repeat('1',64),repeat('3',64),$3,$4,gen_random_uuid())
          ON CONFLICT DO NOTHING`,
          [epoch, node.id, publicKey, node.revision],
        );
      } finally {
        await review.end();
      }
      try {
        await command(offline, "clear-node", node.id);
      } catch {
        throw new Error("Node is still held");
      }
    },
    [Symbol.asyncDispose]: () => postgres[Symbol.asyncDispose](),
  };
}
