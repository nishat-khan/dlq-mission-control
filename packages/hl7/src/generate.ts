import type { AdtEventType } from './types.js';

const FIRST_NAMES = ['JANE', 'JOHN', 'PRIYA', 'WEI', 'AISHA', 'CARLOS', 'FATIMA', 'LARS'];
const LAST_NAMES = ['DOE', 'SMITH', 'PATEL', 'CHEN', 'KHAN', 'GARCIA', 'OKAFOR', 'JENSEN'];
const FACILITIES = ['GENERAL', 'STVINCENT', 'LAKESIDE'];
const WARDS = ['ICU^101^A', 'ER^04^B', 'MED^212^A', 'SURG^305^C'];
const EVENTS: AdtEventType[] = ['ADT^A01', 'ADT^A03', 'ADT^A08'];

export type CorruptionMode =
  | 'drop_msh'
  | 'bad_encoding'
  | 'truncated_msh'
  | 'unknown_event'
  | 'garbled_timestamp'
  | 'missing_pid';

const CORRUPTIONS: CorruptionMode[] = [
  'drop_msh',
  'bad_encoding',
  'truncated_msh',
  'unknown_event',
  'garbled_timestamp',
  'missing_pid',
];

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)] as T;
}

function hl7Now(): string {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export interface Patient {
  mrn: string;
  name: string; // FAMILY^GIVEN
  facility: string;
}

export function newPatient(): Patient {
  return {
    mrn: `MRN${String(100000 + Math.floor(Math.random() * 900000))}`,
    name: `${pick(LAST_NAMES)}^${pick(FIRST_NAMES)}`,
    facility: pick(FACILITIES),
  };
}

/** Build a specific ADT event for a specific patient (session-aware demos). */
export function buildAdtFor(patient: Patient, type: AdtEventType, seq: number): string {
  const controlId = `MSG${String(seq).padStart(6, '0')}`;
  return [
    `MSH|^~\\&|HIS|${patient.facility}|DLQMC|PLATFORM|${hl7Now()}||${type}|${controlId}|P|2.5`,
    `PID|1||${patient.mrn}^^^${patient.facility}^MR||${patient.name}||19800101|F`,
    `PV1|1|I|${pick(WARDS)}|||||||MED`,
  ].join('\n');
}

export function buildAdt(seq: number): string {
  return buildAdtFor(newPatient(), pick(EVENTS), seq);
}

export function corrupt(msg: string, mode: CorruptionMode): string {
  const lines = msg.split('\n');
  switch (mode) {
    case 'drop_msh':
      return lines.slice(1).join('\n');
    case 'bad_encoding':
      return msg.replace('MSH|^~\\&|', 'MSH|#!@|');
    case 'truncated_msh': {
      const msh = (lines[0] ?? '').split('|').slice(0, 7).join('|');
      return [msh, ...lines.slice(1)].join('\n');
    }
    case 'unknown_event':
      return msg.replace(/ADT\^A0[138]/, 'ADT^A99');
    case 'garbled_timestamp':
      return msg.replace(/\|\d{14}\|\|/, '|NOT-A-TIME||');
    case 'missing_pid':
      return lines.filter((l) => !l.startsWith('PID|')).join('\n');
  }
}

export interface GeneratedMessage {
  raw: string;
  intendedValid: boolean;
  corruption?: CorruptionMode;
}

/** Generate one message; roughly `malformedRatio` of them are corrupted. */
export function generateMessage(seq: number, malformedRatio: number): GeneratedMessage {
  const valid = buildAdt(seq);
  if (Math.random() < malformedRatio) {
    const mode = pick(CORRUPTIONS);
    return { raw: corrupt(valid, mode), intendedValid: false, corruption: mode };
  }
  return { raw: valid, intendedValid: true };
}
