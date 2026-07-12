import { ADT_EVENT_LABELS, type AdtEventType, type Hl7ErrorCode, type Hl7ParseResult } from './types.js';

const SUPPORTED_EVENTS = new Set<string>(Object.keys(ADT_EVENT_LABELS));

/**
 * Strict parser for HL7 v2-ish ADT messages. Deliberately picky: real HL7
 * interfaces reject on exactly this kind of structural detail, which is what
 * makes hospital integration queues fill with dead letters.
 */
export function parseHl7(raw: string): Hl7ParseResult {
  const segments = raw
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const msh = segments[0];
  if (!msh || !msh.startsWith('MSH')) {
    return fail('NOT_HL7', 'first segment is not MSH');
  }
  if (!msh.startsWith('MSH|^~\\&|')) {
    return fail('BAD_ENCODING', 'MSH-1/MSH-2 must be |^~\\&');
  }

  const fields = msh.split('|');
  // MSH|^~\&|app|fac|rapp|rfac|ts||type|controlId|processing|version → 12 fields
  if (fields.length < 12) {
    return fail('MISSING_FIELDS', `MSH has ${fields.length} fields, expected >= 12`);
  }

  const type = fields[8] ?? '';
  if (!SUPPORTED_EVENTS.has(type)) {
    return fail('UNSUPPORTED_EVENT', `unsupported message type "${type}"`);
  }

  const ts = fields[6] ?? '';
  const timestamp = parseHl7Timestamp(ts);
  if (!timestamp) {
    return fail('BAD_TIMESTAMP', `MSH-7 "${ts}" is not YYYYMMDDHHMMSS`);
  }

  const pid = segments.find((s) => s.startsWith('PID|'));
  if (!pid) {
    return fail('MISSING_PID', 'no PID segment');
  }
  const pidFields = pid.split('|');
  const mrn = (pidFields[3] ?? '').split('^')[0] ?? '';
  if (!mrn) {
    return fail('MISSING_MRN', 'PID-3 (patient identifier) is empty');
  }
  const rawName = pidFields[5] ?? '';
  const name = rawName ? rawName.split('^').reverse().join(' ').trim() : 'UNKNOWN';

  const pv1 = segments.find((s) => s.startsWith('PV1|'));
  const location = pv1 ? (pv1.split('|')[3] ?? '').split('^').join(' ').trim() || undefined : undefined;

  const eventType = type as AdtEventType;
  return {
    ok: true,
    message: {
      type: eventType,
      event: ADT_EVENT_LABELS[eventType],
      messageControlId: fields[9] ?? '',
      timestamp,
      sendingFacility: fields[3] ?? '',
      patient: { mrn, name },
      location,
    },
  };
}

function parseHl7Timestamp(ts: string): string | null {
  if (!/^\d{14}$/.test(ts)) return null;
  const y = Number(ts.slice(0, 4));
  const mo = Number(ts.slice(4, 6));
  const d = Number(ts.slice(6, 8));
  const h = Number(ts.slice(8, 10));
  const mi = Number(ts.slice(10, 12));
  const s = Number(ts.slice(12, 14));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s)).toISOString();
}

function fail(code: Hl7ErrorCode, detail: string): Hl7ParseResult {
  return { ok: false, error: { code, detail } };
}
