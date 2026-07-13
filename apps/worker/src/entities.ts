import type { Message } from '@aws-sdk/client-sqs';
import { pool } from './db.js';
import { fingerprint } from './sqs.js';

export function entityKeyOf(msg: Message): string | null {
  return msg.MessageAttributes?.entityKey?.StringValue ?? null;
}

/** Upsert an observed dead letter as blocking its entity. */
export async function markBlocking(
  queueId: string,
  msg: Message,
  errorCode?: string,
): Promise<void> {
  const entityKey = entityKeyOf(msg);
  if (!entityKey) return; // legacy/keyless message: not entity-trackable
  await pool.query(
    `INSERT INTO entity_messages (queue_id, fingerprint, entity_key, state, error_code)
     VALUES ($1, $2, $3, 'blocking', $4)
     ON CONFLICT (queue_id, fingerprint) DO UPDATE
       SET state = CASE WHEN entity_messages.state = 'abandoned'
                        THEN 'abandoned' ELSE 'blocking' END,
           last_seen = now(),
           error_code = COALESCE($4, entity_messages.error_code)`,
    [queueId, fingerprint(msg.Body ?? ''), entityKey, errorCode ?? null],
  );
}

/** Redriven: outcome unknown until it either processes or comes back. */
export async function markPending(queueId: string, print: string): Promise<void> {
  await pool.query(
    `UPDATE entity_messages SET state = 'pending', last_seen = now()
     WHERE queue_id = $1 AND fingerprint = $2 AND state <> 'abandoned'`,
    [queueId, print],
  );
}

/** Quarantined/discarded: downstream waiters must STOP waiting on this. */
export async function markAbandoned(queueId: string, print: string): Promise<void> {
  await pool.query(
    `UPDATE entity_messages SET state = 'abandoned', last_seen = now()
     WHERE queue_id = $1 AND fingerprint = $2`,
    [queueId, print],
  );
}

/**
 * Level-triggered sweep: a blocking/pending row not re-observed in the DLQ for
 * GRACE seconds was either processed after redrive or drained — clear it.
 * (Re-appearance flips it back to blocking via markBlocking's upsert.)
 */
export async function sweepStale(graceSeconds = 45): Promise<number> {
  const res = await pool.query(
    `UPDATE entity_messages SET state = 'cleared'
     WHERE state IN ('blocking', 'pending')
       AND last_seen < now() - make_interval(secs => $1)`,
    [graceSeconds],
  );
  return res.rowCount ?? 0;
}
