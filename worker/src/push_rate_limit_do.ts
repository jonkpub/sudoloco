import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";

export const GLOBAL_PUSH_WAKE_WINDOW_MS = 60_000;
export const MAX_GLOBAL_PUSH_WAKES_PER_WINDOW = 30;

/**
 * Deployment-wide push budget. A single named instance prevents callers from
 * evading per-hub limits by rotating attacker-selected `?hub=` values.
 */
export class PushRateLimitDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS push_wake_budget (
          id                INTEGER PRIMARY KEY CHECK (id = 1),
          window_started_at INTEGER NOT NULL,
          wake_count        INTEGER NOT NULL
        )
      `);
    });
  }

  async acquireWakePermit(): Promise<boolean> {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const row = sql
      .exec<{ window_started_at: number; wake_count: number }>(
        "SELECT window_started_at, wake_count FROM push_wake_budget WHERE id = 1",
      )
      .toArray()[0];

    if (
      !row ||
      now < row.window_started_at ||
      now - row.window_started_at >= GLOBAL_PUSH_WAKE_WINDOW_MS
    ) {
      sql.exec(
        `INSERT INTO push_wake_budget (id, window_started_at, wake_count)
          VALUES (1, ?, 1)
          ON CONFLICT (id) DO UPDATE SET
            window_started_at = excluded.window_started_at,
            wake_count = excluded.wake_count`,
        now,
      );
      return true;
    }

    if (row.wake_count >= MAX_GLOBAL_PUSH_WAKES_PER_WINDOW) return false;
    sql.exec("UPDATE push_wake_budget SET wake_count = wake_count + 1 WHERE id = 1");
    return true;
  }
}
