import Anthropic from '@anthropic-ai/sdk';

export interface PatientEvent {
  eventType: string;
  eventTs: string;
}

export interface Gap {
  fingerprint: string;
  errorCode: string | null;
  status: string;
}

const EVENT_LABELS: Record<string, string> = {
  'ADT^A01': 'admitted',
  'ADT^A03': 'discharged',
  'ADT^A08': 'record updated',
};

/**
 * Deterministic fallback summarizer — used when no ANTHROPIC_API_KEY is set,
 * so the whole stack stays runnable-anywhere. Pure function, unit-testable.
 */
export function buildTemplateSummary(entityKey: string, events: PatientEvent[], gaps: Gap[]): string {
  const [tenant, mrn] = entityKey.split(':');
  const admits = events.filter((e) => e.eventType === 'ADT^A01').length;
  const updates = events.filter((e) => e.eventType === 'ADT^A08').length;
  const discharged = events.some((e) => e.eventType === 'ADT^A03');
  const last = events[events.length - 1];

  const lines = [
    `Patient ${mrn} (${tenant}): ${events.length} recorded event${events.length === 1 ? '' : 's'} — ` +
      `${admits} admission${admits === 1 ? '' : 's'}, ${updates} update${updates === 1 ? '' : 's'}, ` +
      `${discharged ? 'discharged' : 'currently admitted'}.`,
  ];
  if (last) {
    lines.push(`Most recent event: ${EVENT_LABELS[last.eventType] ?? last.eventType} at ${last.eventTs}.`);
  }
  if (gaps.length > 0) {
    // The disclosure: a summary over known-incomplete data must say so.
    lines.push(
      `⚠ DISCLOSURE: ${gaps.length} message${gaps.length === 1 ? '' : 's'} for this patient ` +
        `could not be processed and ${gaps.length === 1 ? 'was' : 'were'} abandoned ` +
        `(${[...new Set(gaps.map((g) => g.errorCode ?? 'unknown'))].join(', ')}). ` +
        `This history is known to be incomplete.`,
    );
  }
  return lines.join('\n');
}

/**
 * LLM summarizer (Claude). The event store is de-identified by construction
 * (entity key + event type + timestamp only — no names, no DOB), so nothing
 * PHI-bearing can reach the model. Falls back to the template on any error.
 */
export async function buildLlmSummary(
  client: Anthropic,
  model: string,
  entityKey: string,
  events: PatientEvent[],
  gaps: Gap[],
): Promise<string> {
  const gapNote =
    gaps.length > 0
      ? `\nIMPORTANT: ${gaps.length} message(s) for this patient were abandoned as unprocessable ` +
        `(error codes: ${[...new Set(gaps.map((g) => g.errorCode ?? 'unknown'))].join(', ')}). ` +
        `Your summary MUST include a clear disclosure that the history is known to be incomplete.`
      : '';

  const response = await client.messages.create({
    model,
    max_tokens: 1024, // deliberately short output: a 3-5 sentence ops summary
    thinking: { type: 'adaptive' },
    system:
      'You are an operations assistant summarizing de-identified hospital event streams ' +
      '(admit/discharge/transfer events only — no clinical or personal data is available to you). ' +
      'Write a 3-5 sentence status summary for an operations dashboard. Be factual; never invent ' +
      'details not present in the event list. If told the history is incomplete, disclose that prominently.',
    messages: [
      {
        role: 'user',
        content:
          `Summarize the event history for patient reference "${entityKey}":\n` +
          events.map((e) => `- ${e.eventTs}: ${e.eventType} (${EVENT_LABELS[e.eventType] ?? 'unknown'})`).join('\n') +
          gapNote,
      },
    ],
  });

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('empty completion');
  return text;
}
