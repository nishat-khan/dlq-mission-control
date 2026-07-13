import type { AuditEntry } from '@dlq/shared';
import { desc } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

type Actor = 'operator' | 'reconciler' | 'system' | 'agent';

export async function recordAudit(
  actor: Actor,
  action: string,
  targetType: string,
  targetId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await db.insert(schema.auditLog).values({ actor, action, targetType, targetId, details });
}

export async function listAudit(limit: number): Promise<AuditEntry[]> {
  const rows = await db
    .select()
    .from(schema.auditLog)
    .orderBy(desc(schema.auditLog.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    actor: r.actor,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    details: r.details ?? null,
    ts: r.ts.toISOString(),
  }));
}
