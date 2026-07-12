import type { RedriveJob } from '@dlq/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, pool, schema } from '../db/index.js';
import { recordAudit } from './audit.js';

type JobRow = typeof schema.redriveJobs.$inferSelect;

export function jobToDto(row: JobRow, queueName?: string): RedriveJob {
  return {
    id: row.id,
    queueId: row.queueId,
    queueName,
    state: row.state,
    requestedBy: row.requestedBy,
    ratePerSec: row.ratePerSec,
    totalEstimate: row.totalEstimate,
    redriven: row.redriven,
    quarantined: row.quarantined,
    skipped: row.skipped,
    failed: row.failed,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

async function notifyJobEvent(row: JobRow): Promise<void> {
  await pool.query('SELECT pg_notify($1, $2)', [
    'dlq_events',
    JSON.stringify({ type: 'job', job: jobToDto(row) }),
  ]);
}

export class ConflictError extends Error {
  statusCode = 409;
}

export async function createRedriveJob(
  queueId: string,
  ratePerSec: number | undefined,
  requestedBy: 'operator' | 'reconciler',
): Promise<RedriveJob | null> {
  const queue = await db.query.queues.findFirst({ where: eq(schema.queues.id, queueId) });
  if (!queue) return null;

  const active = await db
    .select({ id: schema.redriveJobs.id })
    .from(schema.redriveJobs)
    .where(
      and(
        eq(schema.redriveJobs.queueId, queueId),
        inArray(schema.redriveJobs.state, ['pending', 'running']),
      ),
    )
    .limit(1);
  if (active.length > 0) {
    throw new ConflictError('a redrive job is already active for this queue');
  }

  const [row] = await db
    .insert(schema.redriveJobs)
    .values({
      queueId,
      requestedBy,
      ratePerSec: ratePerSec ?? queue.redriveRatePerSec,
    })
    .returning();
  if (!row) throw new Error('failed to create job');
  await recordAudit(requestedBy, 'job.created', 'job', row.id, {
    queue: queue.name,
    ratePerSec: row.ratePerSec,
  });
  await notifyJobEvent(row);
  return jobToDto(row, queue.name);
}

export async function listJobs(limit: number, queueId?: string): Promise<RedriveJob[]> {
  const rows = await db
    .select({ job: schema.redriveJobs, queueName: schema.queues.name })
    .from(schema.redriveJobs)
    .innerJoin(schema.queues, eq(schema.redriveJobs.queueId, schema.queues.id))
    .where(queueId ? eq(schema.redriveJobs.queueId, queueId) : undefined)
    .orderBy(desc(schema.redriveJobs.createdAt))
    .limit(limit);
  return rows.map((r) => jobToDto(r.job, r.queueName));
}

export async function getJob(id: string): Promise<RedriveJob | null> {
  const rows = await db
    .select({ job: schema.redriveJobs, queueName: schema.queues.name })
    .from(schema.redriveJobs)
    .innerJoin(schema.queues, eq(schema.redriveJobs.queueId, schema.queues.id))
    .where(eq(schema.redriveJobs.id, id))
    .limit(1);
  const row = rows[0];
  return row ? jobToDto(row.job, row.queueName) : null;
}

/** Durable kill switch: takes effect immediately and survives worker restarts. */
export async function killJob(id: string): Promise<RedriveJob | null> {
  const [row] = await db
    .update(schema.redriveJobs)
    .set({ state: 'killed', finishedAt: new Date() })
    .where(
      and(eq(schema.redriveJobs.id, id), inArray(schema.redriveJobs.state, ['pending', 'running'])),
    )
    .returning();
  if (!row) return null;
  await recordAudit('operator', 'job.killed', 'job', id);
  await notifyJobEvent(row);
  return jobToDto(row);
}
