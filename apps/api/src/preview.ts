import { parseHl7 } from '@dlq/hl7';
import type { PayloadPreview } from '@dlq/shared';

/**
 * The ONE workload-aware seam in the control plane. Everything else treats
 * message bodies as opaque bytes; this renderer turns them into something an
 * operator can read. Swap it out per workload (JSON, protobuf, ...).
 */
export function renderPreview(body: string): PayloadPreview {
  const parsed = parseHl7(body);
  if (parsed.ok) {
    return {
      ok: true,
      title: `${parsed.message.event} — ${parsed.message.patient.name} (${parsed.message.patient.mrn})`,
      detail: `${parsed.message.type} @ ${parsed.message.sendingFacility}${parsed.message.location ? ` · ${parsed.message.location}` : ''}`,
    };
  }
  return {
    ok: false,
    title: 'Unparseable HL7 message',
    detail: parsed.error.detail,
    errorCode: parsed.error.code,
  };
}
