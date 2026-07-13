import { createHash } from 'node:crypto';
import pg from 'pg';

/**
 * The WORKLOAD's own event store (data plane) — deliberately de-identified:
 * entity key, event type, and event time only. No names, no DOB. Downstream
 * consumers (the AI summarizer) physically cannot leak PHI the store never
 * kept — data minimization beats prompt-time redaction.
 *
 * Colocated in the demo Postgres for local simplicity; owned by the workload,
 * not by the control plane (no drizzle migration — the consumer bootstraps it).
 */
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://dlq:dlq@localhost:5433/dlqmc',
  max: 3,
});

export async function ensureEventStore(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS patient_events (
      fingerprint text PRIMARY KEY,
      entity_key  text NOT NULL,
      event_type  text NOT NULL,
      event_ts    timestamptz NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_patient_events_entity
      ON patient_events (entity_key, event_ts);
  `);
}

export function fingerprint(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

/** Idempotent append: redelivered messages never duplicate an event. */
export async function recordEvent(input: {
  fingerprint: string;
  entityKey: string;
  eventType: string;
  eventTs: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO patient_events (fingerprint, entity_key, event_type, event_ts)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (fingerprint) DO NOTHING`,
    [input.fingerprint, input.entityKey, input.eventType, input.eventTs],
  );
}
