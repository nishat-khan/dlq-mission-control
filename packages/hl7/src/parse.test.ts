import { describe, expect, it } from 'vitest';
import { buildAdt, corrupt, type CorruptionMode } from './generate.js';
import { parseHl7 } from './parse.js';
import type { Hl7ErrorCode } from './types.js';

describe('parseHl7', () => {
  it('parses a well-formed ADT message', () => {
    const result = parseHl7(buildAdt(1));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.message.type).toMatch(/^ADT\^A0[138]$/);
    expect(result.message.patient.mrn).toMatch(/^MRN\d{6}$/);
    expect(result.message.messageControlId).toBe('MSG000001');
    expect(new Date(result.message.timestamp).getTime()).not.toBeNaN();
  });

  it('extracts patient name in given-family order', () => {
    const raw = [
      'MSH|^~\\&|HIS|GENERAL|DLQMC|PLATFORM|20260711120000||ADT^A01|MSG000042|P|2.5',
      'PID|1||MRN123456^^^GENERAL^MR||DOE^JANE||19800101|F',
      'PV1|1|I|ICU^101^A|||||||MED',
    ].join('\n');
    const result = parseHl7(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.message.patient.name).toBe('JANE DOE');
    expect(result.message.location).toBe('ICU 101 A');
  });

  // Every corruption mode must map to its precise, typed error code — this is
  // what makes DLQ triage explanations trustworthy.
  const cases: Array<[CorruptionMode, Hl7ErrorCode]> = [
    ['drop_msh', 'NOT_HL7'],
    ['bad_encoding', 'BAD_ENCODING'],
    ['truncated_msh', 'MISSING_FIELDS'],
    ['unknown_event', 'UNSUPPORTED_EVENT'],
    ['garbled_timestamp', 'BAD_TIMESTAMP'],
    ['missing_pid', 'MISSING_PID'],
  ];

  it.each(cases)('corruption %s → error %s', (mode, code) => {
    const result = parseHl7(corrupt(buildAdt(7), mode));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(code);
  });

  it('rejects an empty PID patient identifier', () => {
    const raw = [
      'MSH|^~\\&|HIS|GENERAL|DLQMC|PLATFORM|20260711120000||ADT^A01|MSG000042|P|2.5',
      'PID|1||||DOE^JANE||19800101|F',
    ].join('\n');
    const result = parseHl7(raw);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('MISSING_MRN');
  });

  it('rejects out-of-range timestamps that are 14 digits', () => {
    const raw = buildAdt(1).replace(/\|\d{14}\|\|/, '|20261399250000||');
    const result = parseHl7(raw);
    expect(result.ok).toBe(false);
  });
});
