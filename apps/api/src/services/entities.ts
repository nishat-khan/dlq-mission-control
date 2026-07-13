import type { AgentEntity, EntityCompleteness, EntityMessage } from '@dlq/shared';
import { eq } from 'drizzle-orm';
import { db, pool, schema } from '../db/index.js';

type Row = typeof schema.entityMessages.$inferSelect;

function toDto(row: Row): EntityMessage {
  return {
    queueId: row.queueId,
    fingerprint: row.fingerprint,
    entityKey: row.entityKey,
    state: row.state,
    errorCode: row.errorCode,
    firstSeen: row.firstSeen.toISOString(),
    lastSeen: row.lastSeen.toISOString(),
  };
}

/**
 * KNOWN-failure completeness for one entity. Precise guarantee: "nothing this
 * entity sent is currently dead-lettered or in redrive limbo." Messages lost
 * upstream of the queue are invisible here (that needs producer sequencing).
 */
export async function entityCompleteness(entityKey: string): Promise<EntityCompleteness> {
  const rows = await db
    .select()
    .from(schema.entityMessages)
    .where(eq(schema.entityMessages.entityKey, entityKey));
  const by = (state: Row['state']) => rows.filter((r) => r.state === state).map(toDto);
  const blocking = by('blocking');
  const pending = by('pending');
  return {
    entityKey,
    complete: blocking.length === 0 && pending.length === 0,
    blocking,
    pending,
    abandoned: by('abandoned'),
  };
}

/**
 * Entities the agent page can request summaries for: everything seen in the
 * workload's event store, joined with control-plane blocking state.
 * (Reading patient_events here is demo glue — in production the agent brings
 * its own entity list and the control plane only answers completeness.)
 */
export async function listAgentEntities(): Promise<AgentEntity[]> {
  try {
    return await queryEntities();
  } catch {
    // patient_events belongs to the workload and may not exist yet (consumer
    // creates it on first boot) — fall back to control-plane knowledge only.
    const rows = await db.select().from(schema.entityMessages);
    const byKey = new Map<string, AgentEntity>();
    for (const r of rows) {
      const entry = byKey.get(r.entityKey) ?? {
        entityKey: r.entityKey,
        eventCount: 0,
        lastEventTs: null,
        blockingCount: 0,
        abandonedCount: 0,
      };
      if (r.state === 'blocking' || r.state === 'pending') entry.blockingCount++;
      if (r.state === 'abandoned') entry.abandonedCount++;
      byKey.set(r.entityKey, entry);
    }
    return [...byKey.values()];
  }
}

async function queryEntities(): Promise<AgentEntity[]> {
  const res = await pool.query<{
    entity_key: string;
    event_count: string;
    last_event_ts: Date | null;
    blocking_count: string;
    abandoned_count: string;
  }>(`
    WITH events AS (
      SELECT entity_key, count(*) AS event_count, max(event_ts) AS last_event_ts
      FROM patient_events GROUP BY entity_key
    ),
    dlq AS (
      SELECT entity_key,
             count(*) FILTER (WHERE state IN ('blocking','pending')) AS blocking_count,
             count(*) FILTER (WHERE state = 'abandoned') AS abandoned_count
      FROM entity_messages GROUP BY entity_key
    )
    SELECT COALESCE(e.entity_key, d.entity_key) AS entity_key,
           COALESCE(e.event_count, 0) AS event_count,
           e.last_event_ts,
           COALESCE(d.blocking_count, 0) AS blocking_count,
           COALESCE(d.abandoned_count, 0) AS abandoned_count
    FROM events e FULL OUTER JOIN dlq d USING (entity_key)
    ORDER BY blocking_count DESC, event_count DESC
    LIMIT 100
  `);
  return res.rows.map((r) => ({
    entityKey: r.entity_key,
    eventCount: Number(r.event_count),
    lastEventTs: r.last_event_ts?.toISOString() ?? null,
    blockingCount: Number(r.blocking_count),
    abandonedCount: Number(r.abandoned_count),
  }));
}
