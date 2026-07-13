import {
  DEFAULT_POLICY,
  type PeekedMessage,
  type Queue,
  type QueuePolicy,
  type QueueWithDepth,
  type RegisterQueue,
} from '@dlq/shared';
import { desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { renderPreview } from '../preview.js';
import { fingerprint, peekMessages, queueDepth, resolveQueueUrl } from '../sqs.js';
import { recordAudit } from './audit.js';

type QueueRow = typeof schema.queues.$inferSelect;

export function rowToQueue(row: QueueRow): Queue {
  return {
    id: row.id,
    name: row.name,
    mainQueueUrl: row.mainQueueUrl,
    dlqUrl: row.dlqUrl,
    policy: {
      autoRedrive: row.autoRedrive,
      redriveRatePerSec: row.redriveRatePerSec,
      dlqAlarmDepth: row.dlqAlarmDepth,
      quarantineAfterAttempts: row.quarantineAfterAttempts,
    },
    createdAt: row.createdAt.toISOString(),
  };
}

async function withDepth(row: QueueRow): Promise<QueueWithDepth> {
  const queue = rowToQueue(row);
  const [mainDepth, dlqDepth, samples] = await Promise.all([
    queueDepth(row.mainQueueUrl).catch(() => null),
    queueDepth(row.dlqUrl).catch(() => null),
    db
      .select()
      .from(schema.queueDepthSamples)
      .where(eq(schema.queueDepthSamples.queueId, row.id))
      .orderBy(desc(schema.queueDepthSamples.ts))
      .limit(60),
  ]);
  return {
    ...queue,
    mainDepth,
    dlqDepth,
    inAlarm: dlqDepth !== null && dlqDepth >= queue.policy.dlqAlarmDepth,
    recentSamples: samples.reverse().map((s) => ({
      queueId: s.queueId,
      mainDepth: s.mainDepth,
      dlqDepth: s.dlqDepth,
      ts: s.ts.toISOString(),
    })),
  };
}

export async function listQueues(): Promise<QueueWithDepth[]> {
  const rows = await db.select().from(schema.queues).orderBy(schema.queues.name);
  return Promise.all(rows.map(withDepth));
}

export async function getQueue(id: string): Promise<QueueWithDepth | null> {
  const row = await db.query.queues.findFirst({ where: eq(schema.queues.id, id) });
  return row ? withDepth(row) : null;
}

/** Default DLQ name: `orders` → `orders-dlq`, `orders.fifo` → `orders-dlq.fifo`. */
function defaultDlqName(name: string): string {
  return name.endsWith('.fifo') ? `${name.slice(0, -'.fifo'.length)}-dlq.fifo` : `${name}-dlq`;
}

export async function registerQueue(
  input: RegisterQueue,
  actor: 'operator' | 'system' = 'operator',
): Promise<Queue> {
  const mainQueueUrl = await resolveQueueUrl(input.name);
  const dlqUrl = await resolveQueueUrl(input.dlqName ?? defaultDlqName(input.name));
  const policy: QueuePolicy = { ...DEFAULT_POLICY, ...input.policy };

  const [row] = await db
    .insert(schema.queues)
    .values({
      name: input.name,
      mainQueueUrl,
      dlqUrl,
      autoRedrive: policy.autoRedrive,
      redriveRatePerSec: policy.redriveRatePerSec,
      dlqAlarmDepth: policy.dlqAlarmDepth,
      quarantineAfterAttempts: policy.quarantineAfterAttempts,
    })
    .onConflictDoUpdate({
      target: schema.queues.name,
      set: { mainQueueUrl, dlqUrl },
    })
    .returning();
  if (!row) throw new Error('failed to register queue');
  await recordAudit(actor, 'queue.registered', 'queue', row.id, { name: input.name });
  return rowToQueue(row);
}

export async function patchPolicy(id: string, patch: Partial<QueuePolicy>): Promise<Queue | null> {
  const [row] = await db
    .update(schema.queues)
    .set({
      ...(patch.autoRedrive !== undefined && { autoRedrive: patch.autoRedrive }),
      ...(patch.redriveRatePerSec !== undefined && { redriveRatePerSec: patch.redriveRatePerSec }),
      ...(patch.dlqAlarmDepth !== undefined && { dlqAlarmDepth: patch.dlqAlarmDepth }),
      ...(patch.quarantineAfterAttempts !== undefined && {
        quarantineAfterAttempts: patch.quarantineAfterAttempts,
      }),
    })
    .where(eq(schema.queues.id, id))
    .returning();
  if (!row) return null;
  await recordAudit('operator', 'queue.policy_updated', 'queue', id, patch);
  return rowToQueue(row);
}

/** Peek DLQ messages, enriched with attempt counts and payload previews. */
export async function peekDlq(id: string, limit: number): Promise<PeekedMessage[] | null> {
  const row = await db.query.queues.findFirst({ where: eq(schema.queues.id, id) });
  if (!row) return null;
  const raw = await peekMessages(row.dlqUrl, limit);
  const prints = raw.map((m) => fingerprint(m.body));
  const attempts = prints.length
    ? await db
        .select()
        .from(schema.messageAttempts)
        .where(inArray(schema.messageAttempts.fingerprint, prints))
    : [];
  const attemptsByPrint = new Map(attempts.map((a) => [a.fingerprint, a.redriveAttempts]));
  return raw.map((m, i) => ({
    messageId: m.messageId,
    body: m.body,
    fingerprint: prints[i] ?? '',
    receiveCount: m.receiveCount,
    sentAt: m.sentAt,
    attempts: attemptsByPrint.get(prints[i] ?? '') ?? 0,
    preview: renderPreview(m.body),
  }));
}

/** Idempotent bootstrap: register the demo queue pair if configured. */
export async function bootstrapQueues(): Promise<void> {
  const name = process.env.BOOTSTRAP_QUEUE;
  if (!name) return;
  const existing = await db.query.queues.findFirst({ where: eq(schema.queues.name, name) });
  if (existing) return;
  for (let attempt = 1; ; attempt++) {
    try {
      await registerQueue({ name }, 'system');
      return;
    } catch (err) {
      if (attempt >= 15) throw err; // queue may not exist yet while LocalStack boots
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
