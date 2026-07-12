import pg from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://dlq:dlq@localhost:5433/dlqmc',
  max: 5,
});

/** Publish an event for the API's SSE bridge (pg LISTEN/NOTIFY). */
export async function notify(payload: unknown): Promise<void> {
  await pool.query('SELECT pg_notify($1, $2)', ['dlq_events', JSON.stringify(payload)]);
}

/** Wait until the API has run migrations (queues table exists). */
export async function waitForSchema(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1 FROM queues LIMIT 1');
      return;
    } catch (err) {
      if (attempt >= 60) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

export async function heartbeat(component: string, details: Record<string, unknown>): Promise<void> {
  await pool.query(
    `INSERT INTO runtime_status (component, last_seen, details)
     VALUES ($1, now(), $2)
     ON CONFLICT (component) DO UPDATE SET last_seen = now(), details = $2`,
    [component, JSON.stringify(details)],
  );
}
