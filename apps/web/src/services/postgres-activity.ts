import "server-only";
import type { Socket } from "node:net";
import type { Client } from "pg";

// One instance per private writer attachment, shared by all its gateways.
// Clock changes affect idle measurement only, never leases or the usage ledger.
export class PostgresActivity {
  private readonly clients = new Set<Socket>();
  private paused = false;
  private lastInput: number;
  private change?: string;

  constructor(private readonly now = () => performance.now()) {
    this.lastInput = now();
  }

  attach(client: Socket) {
    if (this.paused) return false;
    this.clients.add(client);
    client.once("close", () => this.clients.delete(client));
    return true;
  }

  async idleSeconds(admin: Client) {
    // Count authenticated sessions to catch connections that start and end
    // between samples. Monitoring uses one existing admin connection.
    // state_change catches completed queries even on pooled idle sockets.
    // An open (including aborted) transaction or a disabled activity tracker
    // cannot prove inactivity. Never include the broker's privileged session.
    const { rows } = await admin.query<{ busy: boolean; change: string }>(`
      SELECT NOT current_setting('track_activities')::boolean OR
        NOT current_setting('track_counts')::boolean OR EXISTS (
        SELECT FROM pg_stat_activity WHERE usename='nmt_consumer'
          AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)
      ) AS busy, concat(
        (SELECT sessions FROM pg_stat_database WHERE datname=current_database()),
        '/', max(state_change)
      ) AS change
      FROM pg_stat_activity WHERE usename='nmt_consumer'`);
    const current = rows[0]!;
    const now = this.now();
    if (current.busy || current.change !== this.change) {
      this.change = current.change;
      this.lastInput = now;
    }
    return (now - this.lastInput) / 1000;
  }

  // Fence new input before the last SQL observation. If the claim loses
  // to a settings edit or heartbeat, let the current connections continue.
  async pauseIfIdle(admin: Client, seconds: number) {
    this.paused = true;
    for (const client of this.clients) client.pause();
    return (await this.idleSeconds(admin)) >= seconds;
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    for (const client of this.clients) client.resume();
  }
}
