import { describe, expect, it } from 'vitest';
import { buildTemplateSummary } from './summarize.js';

const events = [
  { eventType: 'ADT^A01', eventTs: '2026-07-12T01:00:00.000Z' },
  { eventType: 'ADT^A08', eventTs: '2026-07-12T02:00:00.000Z' },
  { eventType: 'ADT^A03', eventTs: '2026-07-12T03:00:00.000Z' },
];

describe('buildTemplateSummary', () => {
  it('summarizes a complete admit-update-discharge history', () => {
    const s = buildTemplateSummary('acme:MRN123456', events, []);
    expect(s).toContain('MRN123456');
    expect(s).toContain('discharged');
    expect(s).not.toContain('DISCLOSURE');
  });

  it('marks an un-discharged patient as currently admitted', () => {
    const s = buildTemplateSummary('acme:MRN123456', events.slice(0, 2), []);
    expect(s).toContain('currently admitted');
  });

  it('always discloses known gaps — correctness over confidence', () => {
    const s = buildTemplateSummary('acme:MRN123456', events, [
      { fingerprint: 'abc', errorCode: 'BAD_TIMESTAMP', status: 'abandoned' },
      { fingerprint: 'def', errorCode: 'MISSING_PID', status: 'abandoned' },
    ]);
    expect(s).toContain('DISCLOSURE');
    expect(s).toContain('BAD_TIMESTAMP');
    expect(s).toContain('incomplete');
  });
});
