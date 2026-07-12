import type { RedriveJob } from '@dlq/shared';
import { pool, notify } from './db.js';
import type { JobCounters, JournalAction } from './logic.js';
import { foldCounters } from './logic.js';

export interface JobRow {
  id: string;
  queue_id: string;
  state: 'pending' | 'running' | 'completed' | 'failed' | 'killed';
  requested_by: 'operator' | 'reconciler';
  rate_per_sec: number;
  total_estimate: number;
  redriven: number;
  quarantined: number;
  skipped: number;
  failed: number;
  error: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface QueueRow {
  id: string;
  name: string;
  main_queue_url: string;
  dlq_url: string;
  auto_redrive: boolean;
  redrive_rate_per_sec: number;
  dlq_alarm_depth: number;
  quarantine_after_attempts: number;
}

export function jobToDto(row: JobRow): RedriveJob {
  return {
    id: row.id,
    queueId: row.queue_id,
    state: row.state,
    requestedBy: row.requested_by,
    ratePerSec: row.rate_per_sec,
    totalEstimate: row.total_estimate,
    redriven: row.redriven,
    quarantined: row.quarantined,
    skipped: row.skipped,
    failed: row.failed,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

/** Resume interrupted `running` jobs first, then pick up new `pending` ones. */
export async function claimNextJob(): Promise<JobRow | null> {
  const res = await pool.query<JobRow>(
    `SELECT * FROM redrive_jobs
     WHERE state IN ('running', 'pending')
     ORDER BY (state = 'running') DESC, created_at ASC
     LIMIT 1`,
  );
  return res.rows[0] ?? null;
}

export async function getQueue(queueId: string): Promise<QueueRow> {
  const res = await pool.query<QueueRow>('SELECT * FROM queues WHERE id = $1', [queueId]);
  const row = res.rows[0];
  if (!row) throw new Error(`queue ${queueId} not found`);
  return row;
}

export async function getJobState(jobId: string): Promise<JobRow['state']> {
  const res = await pool.query<{ state: JobRow['state'] }>(
    'SELECT state FROM redrive_jobs WHERE id = $1',
    [jobId],
  );
  return res.rows[0]?.state ?? 'killed';
}

/** Mark a job running and rebuild its counters from the journal (replay). */
export async function startJob(jobId: string, totalEstimate: number): Promise<JobCounters> {
  const journal = await pool.query<{ action: JournalAction }>(
    'SELECT action FROM redrive_events WHERE job_id = $1',
    [jobId],
  );
  const counters = foldCounters(journal.rows);
  await pool.query(
    `UPDATE redrive_jobs
     SET state = 'running', started_at = COALESCE(started_at, now()),
         total_estimate = GREATEST(total_estimate, $2),
         redriven = $3, quarantined = $4, skipped = $5
     WHERE id = $1`,
    [jobId, totalEstimate, counters.redriven, counters.quarantined, counters.skipped],
  );
  return counters;
}

export async function journalActions(jobId: string, dlqMessageId: string): Promise<Set<JournalAction>> {
  const res = await pool.query<{ action: JournalAction }>(
    'SELECT action FROM redrive_events WHERE job_id = $1 AND dlq_message_id = $2',
    [jobId, dlqMessageId],
  );
  return new Set(res.rows.map((r) => r.action));
}

/** Append a journal entry; idempotent via the unique (job,message,action) index. */
export async function journalAppend(
  jobId: string,
  dlqMessageId: string,
  fingerprint: string,
  action: JournalAction,
): Promise<boolean> {
  const res = await pool.query(
    `INSERT INTO redrive_events (job_id, dlq_message_id, fingerprint, action)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (job_id, dlq_message_id, action) DO NOTHING`,
    [jobId, dlqMessageId, fingerprint, action],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Increment-and-read how many redrives this payload has been through. */
export async function bumpAttempts(fingerprint: string, queueId: string): Promise<number> {
  const res = await pool.query<{ redrive_attempts: number }>(
    `INSERT INTO message_attempts (fingerprint, queue_id, redrive_attempts)
     VALUES ($1, $2, 1)
     ON CONFLICT (fingerprint) DO UPDATE
       SET redrive_attempts = message_attempts.redrive_attempts + 1, last_seen = now()
     RETURNING redrive_attempts`,
    [fingerprint, queueId],
  );
  return res.rows[0]?.redrive_attempts ?? 1;
}

export async function insertQuarantine(input: {
  queueId: string;
  fingerprint: string;
  body: string;
  attempts: number;
  jobId: string;
  reason: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO quarantine (queue_id, fingerprint, body, reason, attempts, job_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.queueId, input.fingerprint, input.body, input.reason, input.attempts, input.jobId],
  );
}

export async function updateCounters(jobId: string, counters: JobCounters, failed: number): Promise<void> {
  await pool.query(
    `UPDATE redrive_jobs SET redriven = $2, quarantined = $3, skipped = $4, failed = $5 WHERE id = $1`,
    [jobId, counters.redriven, counters.quarantined, counters.skipped, failed],
  );
}

export async function finishJob(
  jobId: string,
  state: 'completed' | 'failed' | 'killed',
  error?: string,
): Promise<void> {
  await pool.query(
    `UPDATE redrive_jobs SET state = $2, error = $3, finished_at = now() WHERE id = $1`,
    [jobId, state, error ?? null],
  );
}

export async function loadJob(jobId: string): Promise<JobRow> {
  const res = await pool.query<JobRow>('SELECT * FROM redrive_jobs WHERE id = $1', [jobId]);
  const row = res.rows[0];
  if (!row) throw new Error(`job ${jobId} not found`);
  return row;
}

export async function notifyJob(jobId: string): Promise<void> {
  const row = await loadJob(jobId);
  await notify({ type: 'job', job: jobToDto(row) });
}

export async function recordAudit(
  actor: 'operator' | 'reconciler' | 'system',
  action: string,
  targetType: string,
  targetId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO audit_log (actor, action, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [actor, action, targetType, targetId, details ? JSON.stringify(details) : null],
  );
}
