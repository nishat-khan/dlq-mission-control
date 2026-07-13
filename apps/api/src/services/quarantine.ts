import type { QuarantineItem } from '@dlq/shared';
import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { and, desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { renderPreview } from '../preview.js';
import { sqs } from '../sqs.js';
import { recordAudit } from './audit.js';

type Row = typeof schema.quarantine.$inferSelect;

function toDto(row: Row): QuarantineItem {
  return {
    id: row.id,
    queueId: row.queueId,
    fingerprint: row.fingerprint,
    body: row.body,
    reason: row.reason,
    attempts: row.attempts,
    jobId: row.jobId,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    preview: renderPreview(row.body),
  };
}

export async function listQuarantine(status?: 'held' | 'discarded' | 'released'): Promise<QuarantineItem[]> {
  const rows = await db
    .select()
    .from(schema.quarantine)
    .where(status ? eq(schema.quarantine.status, status) : undefined)
    .orderBy(desc(schema.quarantine.createdAt))
    .limit(200);
  return rows.map(toDto);
}

/** Flip this fingerprint's entity dependency to a given terminal/pending state. */
async function propagateEntityState(
  queueId: string,
  fingerprint: string,
  state: 'abandoned' | 'pending',
): Promise<void> {
  await db
    .update(schema.entityMessages)
    .set({ state, lastSeen: new Date() })
    .where(
      and(
        eq(schema.entityMessages.queueId, queueId),
        eq(schema.entityMessages.fingerprint, fingerprint),
      ),
    );
}

export async function discardQuarantined(id: string): Promise<QuarantineItem | null> {
  const [row] = await db
    .update(schema.quarantine)
    .set({ status: 'discarded' })
    .where(and(eq(schema.quarantine.id, id), eq(schema.quarantine.status, 'held')))
    .returning();
  if (!row) return null;
  // Discard is TERMINAL for downstream waiters: any agent task blocked on this
  // fingerprint must stop waiting and disclose the gap instead of deadlocking.
  await propagateEntityState(row.queueId, row.fingerprint, 'abandoned');
  await recordAudit('operator', 'quarantine.discarded', 'quarantine', id, {
    fingerprint: row.fingerprint,
  });
  return toDto(row);
}

/** One more chance: send the payload back to the main queue, bypassing counters. */
export async function releaseQuarantined(id: string): Promise<QuarantineItem | null> {
  const item = await db.query.quarantine.findFirst({
    where: and(eq(schema.quarantine.id, id), eq(schema.quarantine.status, 'held')),
  });
  if (!item) return null;
  const queue = await db.query.queues.findFirst({ where: eq(schema.queues.id, item.queueId) });
  if (!queue) return null;

  await sqs.send(
    new SendMessageCommand({
      QueueUrl: queue.mainQueueUrl,
      MessageBody: item.body,
      ...(queue.mainQueueUrl.endsWith('.fifo') && {
        // fingerprint keeps per-entity releases ordered among themselves;
        // a fresh dedup id keeps SQS from swallowing the resend
        MessageGroupId: item.fingerprint.slice(0, 32),
        MessageDeduplicationId: crypto.randomUUID(),
      }),
    }),
  );
  const [row] = await db
    .update(schema.quarantine)
    .set({ status: 'released' })
    .where(eq(schema.quarantine.id, id))
    .returning();
  // back in flight: waiters resume waiting (pending), not abandoned
  await propagateEntityState(item.queueId, item.fingerprint, 'pending');
  await recordAudit('operator', 'quarantine.released', 'quarantine', id, {
    fingerprint: item.fingerprint,
    queue: queue.name,
  });
  return row ? toDto(row) : null;
}
