import { ErrorEnvelopeSchema, QuarantineItemSchema, QuarantineStatusSchema } from '@dlq/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  discardQuarantined,
  listQuarantine,
  releaseQuarantined,
} from '../services/quarantine.js';

export async function quarantineRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/quarantine',
    {
      schema: {
        tags: ['quarantine'],
        querystring: z.object({ status: QuarantineStatusSchema.optional() }),
        response: { 200: z.array(QuarantineItemSchema) },
      },
    },
    async (req) => listQuarantine(req.query.status),
  );

  app.post(
    '/quarantine/:id/discard',
    {
      schema: {
        tags: ['quarantine'],
        params: z.object({ id: z.string().uuid() }),
        response: { 200: QuarantineItemSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const item = await discardQuarantined(req.params.id);
      if (!item) return reply.callNotFound();
      return item;
    },
  );

  app.post(
    '/quarantine/:id/redrive-once',
    {
      schema: {
        tags: ['quarantine'],
        params: z.object({ id: z.string().uuid() }),
        response: { 200: QuarantineItemSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const item = await releaseQuarantined(req.params.id);
      if (!item) return reply.callNotFound();
      return item;
    },
  );
}
