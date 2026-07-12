import {
  ErrorEnvelopeSchema,
  PeekedMessageSchema,
  QueuePolicySchema,
  QueueSchema,
  QueueWithDepthSchema,
  RegisterQueueSchema,
} from '@dlq/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getQueue, listQueues, patchPolicy, peekDlq, registerQueue } from '../services/queues.js';

export async function queueRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/queues',
    {
      schema: {
        tags: ['queues'],
        response: { 200: z.array(QueueWithDepthSchema) },
      },
    },
    async () => listQueues(),
  );

  app.post(
    '/queues',
    {
      schema: {
        tags: ['queues'],
        body: RegisterQueueSchema,
        response: { 201: QueueSchema, 400: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const queue = await registerQueue(req.body);
      return reply.code(201).send(queue);
    },
  );

  app.get(
    '/queues/:id',
    {
      schema: {
        tags: ['queues'],
        params: z.object({ id: z.string().uuid() }),
        response: { 200: QueueWithDepthSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const queue = await getQueue(req.params.id);
      if (!queue) return reply.callNotFound();
      return queue;
    },
  );

  app.patch(
    '/queues/:id/policy',
    {
      schema: {
        tags: ['queues'],
        params: z.object({ id: z.string().uuid() }),
        body: QueuePolicySchema.partial(),
        response: { 200: QueueSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const queue = await patchPolicy(req.params.id, req.body);
      if (!queue) return reply.callNotFound();
      return queue;
    },
  );

  app.get(
    '/queues/:id/messages',
    {
      schema: {
        tags: ['queues'],
        params: z.object({ id: z.string().uuid() }),
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }),
        response: { 200: z.array(PeekedMessageSchema), 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const messages = await peekDlq(req.params.id, req.query.limit);
      if (messages === null) return reply.callNotFound();
      return messages;
    },
  );
}
