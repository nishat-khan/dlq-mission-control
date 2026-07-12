import { GetQueueUrlCommand, SQSClient } from '@aws-sdk/client-sqs';

export function sqsClient(): SQSClient {
  return new SQSClient({
    endpoint: process.env.SQS_ENDPOINT ?? 'http://localhost:4566',
    region: process.env.AWS_REGION ?? 'us-east-1',
  });
}

/** Resolve a queue URL by name, retrying while LocalStack finishes booting. */
export async function resolveQueueUrl(client: SQSClient, name: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await client.send(new GetQueueUrlCommand({ QueueName: name }));
      if (res.QueueUrl) return res.QueueUrl;
      throw new Error('empty QueueUrl');
    } catch (err) {
      if (attempt >= 30) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
