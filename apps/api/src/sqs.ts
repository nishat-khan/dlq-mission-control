import {
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { createHash } from 'node:crypto';

export const sqs = new SQSClient({
  endpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
  region: process.env.AWS_REGION ?? 'us-east-1',
});

export function fingerprint(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

export async function resolveQueueUrl(name: string): Promise<string> {
  const res = await sqs.send(new GetQueueUrlCommand({ QueueName: name }));
  if (!res.QueueUrl) throw new Error(`queue "${name}" not found`);
  return res.QueueUrl;
}

export async function queueDepth(queueUrl: string): Promise<number> {
  const res = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages'],
    }),
  );
  return Number(res.Attributes?.ApproximateNumberOfMessages ?? 0);
}

export interface RawPeekedMessage {
  messageId: string;
  body: string;
  receiveCount: number | null;
  sentAt: string | null;
}

/**
 * Non-destructive-ish DLQ peek: short-visibility receives. Peeked messages are
 * hidden for ~1s — an accepted approximation of SQS semantics (documented).
 */
export async function peekMessages(queueUrl: string, limit: number): Promise<RawPeekedMessage[]> {
  const out: RawPeekedMessage[] = [];
  const seen = new Set<string>();
  while (out.length < limit) {
    const res = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: Math.min(10, limit - out.length),
        VisibilityTimeout: 1,
        WaitTimeSeconds: 0,
        MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'],
      }),
    );
    const messages = res.Messages ?? [];
    if (messages.length === 0) break;
    for (const m of messages) {
      if (!m.MessageId || seen.has(m.MessageId)) continue;
      seen.add(m.MessageId);
      const sent = m.Attributes?.SentTimestamp;
      out.push({
        messageId: m.MessageId,
        body: m.Body ?? '',
        receiveCount: m.Attributes?.ApproximateReceiveCount
          ? Number(m.Attributes.ApproximateReceiveCount)
          : null,
        sentAt: sent ? new Date(Number(sent)).toISOString() : null,
      });
    }
  }
  return out;
}
