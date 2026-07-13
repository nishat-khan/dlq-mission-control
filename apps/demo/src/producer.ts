import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { buildAdtFor, corrupt, newPatient, type AdtEventType, type CorruptionMode, type Patient } from '@dlq/hl7';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { resolveQueueUrl, sleep, sqsClient } from './sqs.js';

const log = pino({ name: 'demo-producer' });

const QUEUE_NAME = process.env.QUEUE_NAME ?? 'hl7-ingest.fifo';
const RATE = Number(process.env.PRODUCER_RATE ?? '2'); // messages per second
const MALFORMED_RATIO = Number(process.env.MALFORMED_RATIO ?? '0.2');
const TENANTS = ['acme', 'mercy'];

const CORRUPTIONS: CorruptionMode[] = [
  'drop_msh',
  'bad_encoding',
  'truncated_msh',
  'unknown_event',
  'garbled_timestamp',
  'missing_pid',
];

interface Session {
  tenant: string;
  patient: Patient;
  updates: number;
}

/**
 * Patient session pool: admits patients (A01), emits a few updates (A08), then
 * discharges (A03) — so each entity accumulates a real multi-event history for
 * the downstream summarizer instead of one random event per random patient.
 */
class SessionPool {
  private sessions: Session[] = [];

  next(): { tenant: string; patient: Patient; type: AdtEventType } {
    const admitNew = this.sessions.length === 0 || (this.sessions.length < 12 && Math.random() < 0.3);
    if (admitNew) {
      const session: Session = { tenant: TENANTS[Math.floor(Math.random() * TENANTS.length)]!, patient: newPatient(), updates: 0 };
      this.sessions.push(session);
      return { tenant: session.tenant, patient: session.patient, type: 'ADT^A01' };
    }
    const idx = Math.floor(Math.random() * this.sessions.length);
    const session = this.sessions[idx]!;
    if (session.updates >= 2 && Math.random() < 0.4) {
      this.sessions.splice(idx, 1); // discharge and retire
      return { tenant: session.tenant, patient: session.patient, type: 'ADT^A03' };
    }
    session.updates++;
    return { tenant: session.tenant, patient: session.patient, type: 'ADT^A08' };
  }
}

async function main() {
  const client = sqsClient();
  const queueUrl = await resolveQueueUrl(client, QUEUE_NAME);
  const isFifo = QUEUE_NAME.endsWith('.fifo');
  log.info({ queueUrl, rate: RATE, malformedRatio: MALFORMED_RATIO, isFifo }, 'producer started');

  const pool = new SessionPool();
  let seq = 0;
  let running = true;
  process.on('SIGTERM', () => (running = false));
  process.on('SIGINT', () => (running = false));

  while (running) {
    seq++;
    const { tenant, patient, type } = pool.next();
    let body = buildAdtFor(patient, type, seq);
    let corruption: CorruptionMode | undefined;
    if (Math.random() < MALFORMED_RATIO) {
      corruption = CORRUPTIONS[Math.floor(Math.random() * CORRUPTIONS.length)];
      body = corrupt(body, corruption!);
    }

    // Correlation travels in the ENVELOPE (message attributes + group id), not
    // the payload — the control plane can attribute even unparseable bodies.
    const entityKey = `${tenant}:${patient.mrn}`;
    await client.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: body,
        MessageAttributes: {
          entityKey: { DataType: 'String', StringValue: entityKey },
        },
        ...(isFifo && {
          MessageGroupId: entityKey, // per-patient ordering
          MessageDeduplicationId: randomUUID(), // explicit: never content-based
        }),
      }),
    );
    log.info({ seq, entityKey, type, corruption }, 'sent');
    await sleep(1000 / RATE);
  }
}

main().catch((err) => {
  log.error(err, 'producer crashed');
  process.exit(1);
});
