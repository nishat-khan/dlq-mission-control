import { DeleteMessageCommand, ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import { parseHl7 } from '@dlq/hl7';
import pino from 'pino';
import { resolveQueueUrl, sqsClient } from './sqs.js';

const log = pino({ name: 'demo-consumer' });

const QUEUE_NAME = process.env.QUEUE_NAME ?? 'hl7-ingest';

/**
 * The deliberately picky consumer. Valid HL7 → processed + deleted. Invalid →
 * left on the queue (no delete), so real SQS redelivery + RedrivePolicy move it
 * to the DLQ after maxReceiveCount attempts. This is the workload side of the
 * demo — the control plane knows nothing about HL7.
 */
async function main() {
  const client = sqsClient();
  const queueUrl = await resolveQueueUrl(client, QUEUE_NAME);
  log.info({ queueUrl }, 'consumer started');

  let running = true;
  process.on('SIGTERM', () => (running = false));
  process.on('SIGINT', () => (running = false));

  while (running) {
    const res = await client.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 5,
        MessageSystemAttributeNames: ['ApproximateReceiveCount'],
      }),
    );
    for (const m of res.Messages ?? []) {
      const parsed = parseHl7(m.Body ?? '');
      const receiveCount = m.Attributes?.ApproximateReceiveCount;
      if (parsed.ok) {
        await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle })); // ack
        log.info(
          { event: parsed.message.event, mrn: parsed.message.patient.mrn, receiveCount },
          'processed',
        );
      } else {
        // No delete: message becomes visible again and eventually dead-letters.
        log.warn({ code: parsed.error.code, detail: parsed.error.detail, receiveCount }, 'rejected');
      }
    }
  }
}

main().catch((err) => {
  log.error(err, 'consumer crashed');
  process.exit(1);
});
