import type { Message } from '@aws-sdk/client-sqs';
import pino from 'pino';
import { heartbeat, notify, pool } from './db.js';
import { markAbandoned, markPending } from './entities.js';
import {
  bumpAttempts,
  finishJob,
  getJobState,
  getQueue,
  insertQuarantine,
  journalActions,
  journalAppend,
  notifyJob,
  startJob,
  updateCounters,
  type JobRow,
  type QueueRow,
} from './jobs.js';
import { decideMessage, TokenBucket, type JobCounters } from './logic.js';
import { redriveMessages } from './metrics.js';
import { deleteMessage, fingerprint, queueDepths, receiveBatch, sendMessage } from './sqs.js';

const log = pino({ name: 'redrive-executor' });

/**
 * Execute one redrive job to completion. Crash-safe by construction:
 * every side effect is journaled, and processing any message starts by
 * consulting the journal — so a restarted worker resumes exactly where the
 * previous process died, without double-redriving.
 */
export async function runJob(job: JobRow): Promise<void> {
  const queue = await getQueue(job.queue_id);
  const depths = await queueDepths(queue.dlq_url);
  const counters = await startJob(job.id, depths.visible + depths.inFlight);
  let failed = job.failed;
  await notifyJob(job.id);
  log.info({ jobId: job.id, queue: queue.name, resume: counters }, 'job running');

  const bucket = new TokenBucket(job.rate_per_sec);
  let consecutiveEmpty = 0;
  let lastNotify = 0;

  const maybeNotify = async (force = false) => {
    if (force || Date.now() - lastNotify > 300) {
      lastNotify = Date.now();
      await updateCounters(job.id, counters, failed);
      await notifyJob(job.id);
      await heartbeat('worker', { currentJobId: job.id });
    }
  };

  for (;;) {
    // Durable kill switch: state lives in postgres, so it survives restarts.
    const state = await getJobState(job.id);
    if (state === 'killed') {
      await updateCounters(job.id, counters, failed);
      await finishJob(job.id, 'killed');
      await notifyJob(job.id);
      log.warn({ jobId: job.id }, 'job killed');
      return;
    }

    const batch = await receiveBatch(queue.dlq_url);
    if (batch.length === 0) {
      consecutiveEmpty++;
      const d = await queueDepths(queue.dlq_url);
      if (consecutiveEmpty >= 3 && d.visible === 0 && d.inFlight === 0) {
        await updateCounters(job.id, counters, failed);
        await finishJob(job.id, 'completed');
        await notifyJob(job.id);
        log.info({ jobId: job.id, counters }, 'job completed');
        return;
      }
      continue;
    }
    consecutiveEmpty = 0;

    for (const msg of batch) {
      await bucket.take(); // declarative rate limit from the job
      try {
        await processMessage(job, queue, msg, counters);
      } catch (err) {
        failed++;
        redriveMessages.inc({ outcome: 'failed' });
        log.error({ err, messageId: msg.MessageId }, 'message processing failed; will retry via visibility timeout');
      }
      await maybeNotify();
    }
    await maybeNotify(true);
  }
}

async function processMessage(
  job: JobRow,
  queue: QueueRow,
  msg: Message,
  counters: JobCounters,
): Promise<void> {
  const messageId = msg.MessageId;
  const receiptHandle = msg.ReceiptHandle;
  if (!messageId || !receiptHandle) return;
  const body = msg.Body ?? '';
  const print = fingerprint(body);

  const prior = await journalActions(job.id, messageId);

  // Increment-then-decide, but only the first time this job sees the message.
  const attempts =
    prior.size > 0 ? await currentAttempts(print) : await bumpAttempts(print, queue.id);

  const decision = decideMessage(prior, attempts, queue.quarantine_after_attempts);

  switch (decision.kind) {
    case 'ghost':
      // Fully handled in a previous life; this receive is a redelivery ghost.
      await deleteMessage(queue.dlq_url, receiptHandle);
      if (await journalAppend(job.id, messageId, print, 'skipped_duplicate')) {
        counters.skipped++;
        redriveMessages.inc({ outcome: 'skipped' });
      }
      return;

    case 'finish_delete':
      // Crashed between send and delete: the send already counted via journal
      // fold at resume. Complete the step without resending.
      await deleteMessage(queue.dlq_url, receiptHandle);
      await journalAppend(job.id, messageId, print, 'deleted');
      return;

    case 'quarantine':
      await insertQuarantine({
        queueId: queue.id,
        fingerprint: print,
        body,
        attempts,
        jobId: job.id,
        reason: `exceeded quarantine threshold (${attempts} redrive attempts >= ${queue.quarantine_after_attempts})`,
      });
      if (await journalAppend(job.id, messageId, print, 'quarantined')) {
        counters.quarantined++;
        redriveMessages.inc({ outcome: 'quarantined' });
      }
      await deleteMessage(queue.dlq_url, receiptHandle);
      // terminal for downstream waiters: stop waiting on this fingerprint
      await markAbandoned(queue.id, print);
      await notify({ type: 'quarantine', queueId: queue.id });
      return;

    case 'resend':
      await sendMessage(queue.main_queue_url, body, msg);
      if (await journalAppend(job.id, messageId, print, 'sent')) {
        counters.redriven++;
        redriveMessages.inc({ outcome: 'redriven' });
      }
      await deleteMessage(queue.dlq_url, receiptHandle);
      await journalAppend(job.id, messageId, print, 'deleted');
      // downstream: redriven, outcome unknown until it processes or returns
      await markPending(queue.id, print);
      return;
  }
}

async function currentAttempts(print: string): Promise<number> {
  const res = await pool.query<{ redrive_attempts: number }>(
    'SELECT redrive_attempts FROM message_attempts WHERE fingerprint = $1',
    [print],
  );
  return res.rows[0]?.redrive_attempts ?? 1;
}
