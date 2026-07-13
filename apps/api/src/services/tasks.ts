import type { PatchSummaryTask, SummaryTask } from '@dlq/shared';
import { desc, eq, inArray } from 'drizzle-orm';
import { db, pool, schema } from '../db/index.js';
import { recordAudit } from './audit.js';

type Row = typeof schema.summaryTasks.$inferSelect;

function toDto(row: Row): SummaryTask {
  return {
    id: row.id,
    entityKey: row.entityKey,
    state: row.state,
    blockedOn: row.blockedOn ?? null,
    gaps: row.gaps ?? null,
    summary: row.summary,
    generator: row.generator,
    error: row.error,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function notifyTask(row: Row): Promise<void> {
  await pool.query('SELECT pg_notify($1, $2)', [
    'dlq_events',
    JSON.stringify({ type: 'task', task: toDto(row) }),
  ]);
}

export async function createTask(entityKey: string): Promise<SummaryTask> {
  // one live task per entity: re-requesting while one is in flight returns it
  const existing = await db
    .select()
    .from(schema.summaryTasks)
    .where(
      inArray(schema.summaryTasks.state, ['pending', 'blocked', 'summarizing']),
    );
  const live = existing.find((t) => t.entityKey === entityKey);
  if (live) return toDto(live);

  const [row] = await db.insert(schema.summaryTasks).values({ entityKey }).returning();
  if (!row) throw new Error('failed to create task');
  await recordAudit('operator', 'summary.requested', 'summary_task', row.id, { entityKey });
  await notifyTask(row);
  return toDto(row);
}

export async function listTasks(states?: string[]): Promise<SummaryTask[]> {
  const rows = await db
    .select()
    .from(schema.summaryTasks)
    .where(
      states?.length
        ? inArray(schema.summaryTasks.state, states as Row['state'][])
        : undefined,
    )
    .orderBy(desc(schema.summaryTasks.createdAt))
    .limit(50);
  return rows.map(toDto);
}

/** Agent-side updates (state transitions, summaries, disclosures). Audited. */
export async function patchTask(id: string, patch: PatchSummaryTask): Promise<SummaryTask | null> {
  const [row] = await db
    .update(schema.summaryTasks)
    .set({
      ...(patch.state !== undefined && { state: patch.state }),
      ...(patch.blockedOn !== undefined && { blockedOn: patch.blockedOn }),
      ...(patch.gaps !== undefined && { gaps: patch.gaps }),
      ...(patch.summary !== undefined && { summary: patch.summary }),
      ...(patch.generator !== undefined && { generator: patch.generator }),
      ...(patch.error !== undefined && { error: patch.error }),
      updatedAt: new Date(),
    })
    .where(eq(schema.summaryTasks.id, id))
    .returning();
  if (!row) return null;
  if (patch.state === 'complete' || patch.state === 'complete_with_gaps' || patch.state === 'failed') {
    await recordAudit('agent', `summary.${patch.state}`, 'summary_task', id, {
      entityKey: row.entityKey,
      generator: row.generator,
      gaps: row.gaps?.length ?? 0,
    });
  }
  await notifyTask(row);
  return toDto(row);
}
