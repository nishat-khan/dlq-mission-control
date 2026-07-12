import { SendMessageCommand } from '@aws-sdk/client-sqs';
import { generateMessage } from '@dlq/hl7';
import pino from 'pino';
import { resolveQueueUrl, sleep, sqsClient } from './sqs.js';

const log = pino({ name: 'demo-producer' });

const QUEUE_NAME = process.env.QUEUE_NAME ?? 'hl7-ingest';
const RATE = Number(process.env.PRODUCER_RATE ?? '2'); // messages per second
const MALFORMED_RATIO = Number(process.env.MALFORMED_RATIO ?? '0.2');

async function main() {
  const client = sqsClient();
  const queueUrl = await resolveQueueUrl(client, QUEUE_NAME);
  log.info({ queueUrl, rate: RATE, malformedRatio: MALFORMED_RATIO }, 'producer started');

  let seq = 0;
  let running = true;
  process.on('SIGTERM', () => (running = false));
  process.on('SIGINT', () => (running = false));

  while (running) {
    seq++;
    const msg = generateMessage(seq, MALFORMED_RATIO);
    await client.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: msg.raw }));
    log.info({ seq, intendedValid: msg.intendedValid, corruption: msg.corruption }, 'sent');
    await sleep(1000 / RATE);
  }
}

main().catch((err) => {
  log.error(err, 'producer crashed');
  process.exit(1);
});
