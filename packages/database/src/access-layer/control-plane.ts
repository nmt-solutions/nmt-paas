import { Pool, type PoolClient, type PoolConfig } from "pg";
import { clusterIdentitySql } from "./cluster-identity";

type Checkout = Parameters<Pool["connect"]>[0];
type Binding = { epoch: string | null; activation: string; local: boolean };

// Keep the process on the incarnation it first used. Check the independent
// fence on *every* checkout, including Pool.query and already warm workers.
class ControlPool extends Pool {
  private epoch?: string | null;
  private activation?: string;
  private readonly checked = new WeakSet<PoolClient>();
  private authority?: Pool;

  private async verify(client: PoolClient) {
    if (!this.checked.has(client)) {
      const {
        rows: [binding],
      } = await client.query<Binding>(
        `SELECT epoch, activation,
          (cluster=${clusterIdentitySql} OR (epoch IS NULL AND cluster=current_setting('cluster_name')))
          AND db=current_database()
          AND checkpoint IS NULL AND activation IS NOT NULL AND NOT pg_is_in_recovery() AS local
          FROM "ControlPlane" WHERE singleton`,
      );
      if (!binding?.local) throw new Error("Unexpected database");
      if (
        this.epoch !== undefined &&
        (this.epoch !== binding.epoch || this.activation !== binding.activation)
      )
        throw new Error("Restart required");
      this.epoch = binding.epoch;
      this.activation = binding.activation;
      this.checked.add(client);
    }
    if (this.epoch === null) return;

    const connectionString = process.env.CONTROL_AUTHORITY_DATABASE_URL;
    if (!connectionString) throw new Error("Missing authority");
    if (!this.authority) {
      this.authority = new Pool({
        connectionString,
        connectionTimeoutMillis: 3000,
        query_timeout: 3000,
        allowExitOnIdle: true,
      });
      // pg discards a disconnected idle client. The next checkout must
      // still obtain a live answer before returning a management session.
      this.authority.on("error", () => {});
    }
    // A lagging standby can still report the previous epoch as active.
    // Check leadership in the same statement that reads the fence.
    const current = await this.authority.query(
      `SELECT 1 FROM "ControlAuthority" WHERE epoch=$1 AND activation=$2
        AND phase='active' AND NOT pg_is_in_recovery()`,
      [this.epoch, this.activation],
    );
    if (current.rowCount !== 1) throw new Error("Inactive authority");
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: Checkout): void;
  override connect(callback?: Checkout) {
    const acquire = super.connect().then(async (client) => {
      try {
        await this.verify(client);
        return client;
      } catch {
        client.release(true);
        throw new Error("Control plane unavailable");
      }
    });
    if (!callback) return acquire;
    void acquire.then(
      (client) => callback(undefined, client, client.release),
      (error) => callback(error, undefined, () => {}),
    );
  }

  override async end() {
    await super.end();
    await this.authority?.end();
  }
}

export function controlPool(config: PoolConfig): Pool {
  return new ControlPool(config);
}
