import "server-only";
import type { Socket } from "node:net";
import type { Client } from "pg";
import type { Execution } from "@repo/database/schema";

// One instance per private writer attachment, shared by all its gateways.
// The activity clock affects load and idleness, never lease time or usage.
export class PostgresActivity {
  private readonly clients = new Set<Socket>();
  private paused = false;
  private lastInput: number;
  private change?: string;
  private runnable = 0;
  private busy = false;
  private tracked = false;
  private samples: { at: number; saturated: boolean }[] = [];
  private quietSince?: number;
  private version?: number;

  constructor(private readonly now = () => performance.now()) {
    this.lastInput = now();
  }

  attach(client: Socket) {
    if (this.paused) return false;
    this.clients.add(client);
    client.once("close", () => this.clients.delete(client));
    return true;
  }

  async idleSeconds(admin: Client, priorSeconds = 0) {
    // Count authenticated sessions to catch connections that start and end
    // between samples. Monitoring uses one existing admin connection.
    // state_change catches completed queries even on pooled idle sockets.
    // An open (including aborted) transaction or a disabled activity tracker
    // cannot prove inactivity. Never include the broker's privileged session.
    const { rows } = await admin.query<{
      busy: boolean;
      change: string;
      tracked: boolean;
      runnable: number;
    }>(`
      SELECT NOT current_setting('track_activities')::boolean OR
        NOT current_setting('track_counts')::boolean OR EXISTS (
        SELECT FROM pg_stat_activity WHERE usename='nmt_consumer'
          AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)
      ) AS busy,
        current_setting('track_activities')::boolean AND
          current_setting('track_counts')::boolean AS tracked,
        count(*) FILTER (WHERE state='active' AND wait_event IS NULL)::int AS runnable,
        concat(
        (SELECT sessions FROM pg_stat_database WHERE datname=current_database()),
        '/', max(state_change)
      ) AS change
      FROM pg_stat_activity WHERE usename='nmt_consumer'`);
    const current = rows[0]!;
    this.runnable = current.runnable;
    this.busy = current.busy;
    this.tracked = current.tracked;
    const now = this.now();
    if (current.busy || current.change !== this.change) {
      // An automatic scale-in is not customer activity. Carry only the
      // measured idle interval, and only until the first new connection.
      const carry =
        this.change === undefined && !current.busy && this.clients.size === 0;
      this.change = current.change;
      this.lastInput = carry ? now - priorSeconds * 1000 : now;
    }
    return (now - this.lastInput) / 1000;
  }

  // Runnable consumer statements indicate demand for CPU. Waiting on a
  // lock, a timer or client input does not. Give scale-in a longer window
  // and never scale in over an open transaction.
  load(run: Execution, cu: number, allow: boolean) {
    const range = run.postgresRange;
    const version = run.postgresSizeVersion ?? 0;
    const ready =
      allow && this.tracked && run.state === "running" && !run.stopRequested;
    if (!range || !ready || version !== this.version) {
      this.samples = [];
      this.quietSince = undefined;
      this.version = version;
    }
    if (!range || !ready) return;

    const now = this.now();
    // A short query can finish between samples. Its state change still
    // resets the quiet minute, even when the pooled connection is idle.
    this.quietSince = this.busy
      ? undefined
      : Math.max(this.quietSince ?? now, this.lastInput);
    if (
      cu > range.min &&
      this.quietSince !== undefined &&
      now - this.quietSince >= 60000
    )
      return "down";

    // Keep one sample at the start of the five-second window. A brief
    // I/O wait should not hide sustained pressure, nor count as work.
    this.samples.push({ at: now, saturated: this.runnable >= cu });
    while (this.samples[1] && this.samples[1].at <= now - 5000)
      this.samples.shift();
    if (
      cu < range.max &&
      this.busy &&
      this.samples.length >= 8 &&
      this.samples[0]!.at <= now - 5000 &&
      this.samples.filter((sample) => sample.saturated).length >=
        0.8 * this.samples.length
    )
      return "up";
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
