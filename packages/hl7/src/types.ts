export type AdtEventType = 'ADT^A01' | 'ADT^A03' | 'ADT^A08';

export const ADT_EVENT_LABELS: Record<AdtEventType, string> = {
  'ADT^A01': 'Admit',
  'ADT^A03': 'Discharge',
  'ADT^A08': 'Update patient',
};

export interface Hl7Message {
  type: AdtEventType;
  event: string; // human label, e.g. "Admit"
  messageControlId: string;
  timestamp: string; // ISO 8601
  sendingFacility: string;
  patient: {
    mrn: string;
    name: string;
  };
  location?: string;
}

export type Hl7ErrorCode =
  | 'NOT_HL7'
  | 'BAD_ENCODING'
  | 'MISSING_FIELDS'
  | 'UNSUPPORTED_EVENT'
  | 'BAD_TIMESTAMP'
  | 'MISSING_PID'
  | 'MISSING_MRN';

export type Hl7ParseResult =
  | { ok: true; message: Hl7Message }
  | { ok: false; error: { code: Hl7ErrorCode; detail: string } };
