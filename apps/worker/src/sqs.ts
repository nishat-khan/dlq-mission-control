import {
  DeleteMessageCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
  type Message,
} from '@aws-sdk/client-sqs';
import { createHash } from 'node:crypto';

export const sqs = new SQSClient({
  endpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
  region: process.env.AWS_REGION ?? 'us-east-1',
});

export function fingerprint(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

export async function receiveBatch(queueUrl: string, max = 10): Promise<Message[]> {
  const res = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: max,
      WaitTimeSeconds: 1,
      VisibilityTimeout: 60,
      MessageSystemAttributeNames: ['MessageGroupId'],
      MessageAttributeNames: ['All'],
    }),
  );
  return res.Messages ?? [];
}

/**
 * FIFO-aware resend. Two rules that matter:
 * - copy the original MessageGroupId so per-entity ordering survives redrive
 * - mint a FRESH MessageDeduplicationId — reusing the original (or content
 *   dedup) would make SQS silently swallow the redrive inside the 5-minute
 *   dedup window, which looks exactly like a lost message.
 */
export async function sendMessage(queueUrl: string, body: string, original?: Message): Promise<void> {
  const isFifo = queueUrl.endsWith('.fifo');
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: body,
      MessageAttributes: original?.MessageAttributes,
      ...(isFifo && {
        MessageGroupId: original?.Attributes?.MessageGroupId ?? 'redrive',
        MessageDeduplicationId: crypto.randomUUID(),
      }),
    }),
  );
}

export async function deleteMessage(queueUrl: string, receiptHandle: string): Promise<void> {
  await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: receiptHandle }));
}

export interface QueueDepths {
  visible: number;
  inFlight: number;
}

export async function queueDepths(queueUrl: string): Promise<QueueDepths> {
  const res = await sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    }),
  );
  return {
    visible: Number(res.Attributes?.ApproximateNumberOfMessages ?? 0),
    inFlight: Number(res.Attributes?.ApproximateNumberOfMessagesNotVisible ?? 0),
  };
}
