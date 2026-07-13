import Anthropic from '@anthropic-ai/sdk';
import type { EntityCompleteness, SummaryTask } from '@dlq/shared';
import pg from 'pg';
import pino from 'pino';
import { buildLlmSummary, buildTemplateSummary, type Gap, type PatientEvent } from './summarize.js';

const log = pino({ name: 'summarizer-agent' });

const API_URL = process.env.API_URL ?? 'http://localhost:4000';
const MODEL = process.env.SUMMARIZER_MODEL ?? 'claude-opus-4-8';
const TICK_MS = 3000;

/**
 * The AI agent — deliberately a GOVERNED CONSUMER of the control plane, not a
 * privileged component:
 *   - tasks, completeness, and heartbeats all go through the public REST API
 *     (audited; the audit log attributes its actions to actor 'agent')
 *   - its ONE data-plane privilege is reading the workload's own de-identified
 *     event store (it is a downstream consumer of that workload)
 *   - it never touches queues, journals, or quarantine directly
 *
 * The LLM is the thinnest layer: Claude when ANTHROPIC_API_KEY is set, a
 * deterministic template otherwise — completeness gating, blocking, and
 * disclosure semantics are identical either way.
 */
const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

const store = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://dlq:dlq@localhost:5433/dlqmc',
  max: 3,
});

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}`);
  return res.json() as Promise<T>;
}

const patchTask = (id: string, body: Record<string, unknown>) =>
  api<SummaryTask>(`/agent/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) });

async function readEvents(entityKey: string): Promise<PatientEvent[]> {
  const res = await store.query<{ event_type: string; event_ts: Date }>(
    // Event-time ordering: redriven late arrivals slot into their correct
    // place in the history regardless of when they were processed.
    `SELECT event_type, event_ts FROM patient_events
     WHERE entity_key = $1 ORDER BY event_ts ASC`,
    [entityKey],
  );
  return res.rows.map((r) => ({ eventType: r.event_type, eventTs: r.event_ts.toISOString() }));
}

async function processTask(task: SummaryTask): Promise<void> {
  const completeness = await api<EntityCompleteness>(
    `/entities/${encodeURIComponent(task.entityKey)}/completeness`,
  );

  if (!completeness.complete) {
    // Blocked: known failures are pending for this entity. Surface exactly
    // WHAT we are waiting on — this is the dependency made visible.
    const blockedOn = [...completeness.blocking, ...completeness.pending].map((m) => ({
      fingerprint: m.fingerprint,
      state: m.state,
      errorCode: m.errorCode,
    }));
    if (task.state !== 'blocked' || JSON.stringify(task.blockedOn) !== JSON.stringify(blockedOn)) {
      await patchTask(task.id, { state: 'blocked', blockedOn });
      log.info({ task: task.id, entityKey: task.entityKey, blockedOn: blockedOn.length }, 'task blocked');
    }
    return;
  }

  // Ready. Abandoned messages become disclosed gaps, not silent omissions.
  const gaps: Gap[] = completeness.abandoned.map((m) => ({
    fingerprint: m.fingerprint,
    errorCode: m.errorCode,
    status: 'abandoned',
  }));

  await patchTask(task.id, { state: 'summarizing', blockedOn: null });
  const events = await readEvents(task.entityKey);

  let summary: string;
  let generator: string;
  if (anthropic) {
    try {
      summary = await buildLlmSummary(anthropic, MODEL, task.entityKey, events, gaps);
      generator = MODEL;
    } catch (err) {
      log.warn({ err }, 'LLM summary failed; falling back to template');
      summary = buildTemplateSummary(task.entityKey, events, gaps);
      generator = 'template (llm fallback)';
    }
  } else {
    summary = buildTemplateSummary(task.entityKey, events, gaps);
    generator = 'template';
  }

  await patchTask(task.id, {
    state: gaps.length > 0 ? 'complete_with_gaps' : 'complete',
    summary,
    generator,
    gaps: gaps.length > 0 ? gaps : null,
  });
  log.info(
    { task: task.id, entityKey: task.entityKey, events: events.length, gaps: gaps.length, generator },
    'summary complete',
  );
}

async function main() {
  log.info({ apiUrl: API_URL, llm: anthropic ? MODEL : 'template-only' }, 'summarizer agent started');
  let running = true;
  process.on('SIGTERM', () => (running = false));
  process.on('SIGINT', () => (running = false));

  while (running) {
    try {
      await api(`/status/summarizer`, {
        method: 'POST',
        body: JSON.stringify({ llm: anthropic ? MODEL : 'template' }),
      });
      const tasks = await api<SummaryTask[]>('/agent/tasks?states=pending,blocked');
      for (const task of tasks) {
        try {
          await processTask(task);
        } catch (err) {
          log.error({ err, task: task.id }, 'task failed');
          await patchTask(task.id, {
            state: 'failed',
            error: err instanceof Error ? err.message : String(err),
          }).catch(() => {});
        }
      }
    } catch (err) {
      log.warn({ err }, 'tick failed (api unreachable?)');
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
  await store.end();
}

main().catch((err) => {
  log.error(err, 'summarizer crashed');
  process.exit(1);
});
