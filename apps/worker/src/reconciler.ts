import pino from 'pino';
import { heartbeat, notify, pool } from './db.js';
import type { QueueRow } from './jobs.js';
import { recordAudit } from './jobs.js';
import { shouldAutoRedrive } from './logic.js';
import { dlqDepth, mainDepth, reconcilerTicks } from './metrics.js';
import { queueDepths } from './sqs.js';

const log = pino({ name: 'reconciler' });
const TICK_MS = 5000;

/**
 * The reconciliation loop: observe actual state (real SQS depths), compare
 * against desired state (declarative queue policy), and converge by spawning
 * redrive jobs through the same tables the operator API uses.
 */
export async function reconcilerLoop(isRunning: () => boolean): Promise<void> {
  let ticks = 0;
  while (isRunning()) {
    try {
      await tick();
      ticks++;
      if (ticks % 120 === 0) await pruneSamples();
    } catch (err) {
      log.error({ err }, 'reconciler tick failed');
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

async function tick(): Promise<void> {
  reconcilerTicks.inc();
  const queues = await pool.query<QueueRow>('SELECT * FROM queues');
  for (const q of queues.rows) {
    const [main, dlq] = await Promise.all([queueDepths(q.main_queue_url), queueDepths(q.dlq_url)]);
    mainDepth.set({ queue: q.name }, main.visible);
    dlqDepth.set({ queue: q.name }, dlq.visible);

    await pool.query(
      'INSERT INTO queue_depth_samples (queue_id, main_depth, dlq_depth) VALUES ($1, $2, $3)',
      [q.id, main.visible, dlq.visible],
    );
    await notify({
      type: 'depth',
      sample: {
        queueId: q.id,
        mainDepth: main.visible,
        dlqDepth: dlq.visible,
        ts: new Date().toISOString(),
      },
    });

    const active = await pool.query(
      `SELECT 1 FROM redrive_jobs WHERE queue_id = $1 AND state IN ('pending','running') LIMIT 1`,
      [q.id],
    );

    const decision = shouldAutoRedrive({
      autoRedrive: q.auto_redrive,
      dlqDepth: dlq.visible,
      dlqAlarmDepth: q.dlq_alarm_depth,
      hasActiveJob: (active.rowCount ?? 0) > 0,
    });

    if (decision) {
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO redrive_jobs (queue_id, requested_by, rate_per_sec)
         VALUES ($1, 'reconciler', $2) RETURNING id`,
        [q.id, q.redrive_rate_per_sec],
      );
      const jobId = inserted.rows[0]?.id;
      log.info({ queue: q.name, dlqDepth: dlq.visible, jobId }, 'auto-redrive: alarm depth tripped');
      await recordAudit('reconciler', 'job.created', 'job', jobId ?? 'unknown', {
        queue: q.name,
        dlqDepth: dlq.visible,
        alarmDepth: q.dlq_alarm_depth,
        ratePerSec: q.redrive_rate_per_sec,
      });
    }
  }
  await heartbeat('reconciler', { queues: queues.rowCount });
}

async function pruneSamples(): Promise<void> {
  await pool.query(`DELETE FROM queue_depth_samples WHERE ts < now() - interval '2 hours'`);
}
