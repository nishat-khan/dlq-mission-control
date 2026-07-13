import { DeleteMessageCommand, ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import { parseHl7 } from '@dlq/hl7';
import pino from 'pino';
import { resolveQueueUrl, sqsClient } from './sqs.js';
import { ensureEventStore, fingerprint, recordEvent } from './store.js';

const log = pino({ name: 'demo-consumer' });

const QUEUE_NAME = process.env.QUEUE_NAME ?? 'hl7-ingest.fifo';

/**
 * The deliberately picky consumer. Valid HL7 → recorded in the (de-identified)
 * event store + acked. Invalid → left unacked, so real SQS redelivery +
 * RedrivePolicy move it to the DLQ after maxReceiveCount attempts.
 *
 * FIFO nuance worth watching in the logs: an unacked message blocks its whole
 * MessageGroup (this patient's later events) until it dead-letters — queue
 * hygiene is not optional on FIFO queues.
 */
async function main() {
  const client = sqsClient();
  const queueUrl = await resolveQueueUrl(client, QUEUE_NAME);
  await ensureEventStore();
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
        MessageAttributeNames: ['entityKey'],
      }),
    );
    for (const m of res.Messages ?? []) {
      const body = m.Body ?? '';
      const parsed = parseHl7(body);
      const receiveCount = m.Attributes?.ApproximateReceiveCount;
      const entityKey = m.MessageAttributes?.entityKey?.StringValue;
      if (parsed.ok && entityKey) {
        await recordEvent({
          fingerprint: fingerprint(body),
          entityKey,
          eventType: parsed.message.type,
          eventTs: parsed.message.timestamp,
        });
        await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle })); // ack
        log.info({ event: parsed.message.event, entityKey, receiveCount }, 'processed');
      } else {
        // No delete: the message (and, on FIFO, its whole group) waits until
        // SQS dead-letters it.
        const reason = parsed.ok ? { code: 'MISSING_ENTITY_KEY', detail: 'no entityKey attribute' } : parsed.error;
        log.warn({ ...reason, entityKey, receiveCount }, 'rejected');
      }
    }
  }
}

main().catch((err) => {
  log.error(err, 'consumer crashed');
  process.exit(1);
});
