import { ErrorEnvelopeSchema, RedriveJobSchema, StartRedriveSchema } from '@dlq/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createRedriveJob, getJob, killJob, listJobs } from '../services/jobs.js';

export async function jobRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post(
    '/queues/:id/redrive',
    {
      schema: {
        tags: ['jobs'],
        params: z.object({ id: z.string().uuid() }),
        body: StartRedriveSchema,
        response: { 201: RedriveJobSchema, 404: ErrorEnvelopeSchema, 409: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const job = await createRedriveJob(req.params.id, req.body.ratePerSec, 'operator');
      if (!job) return reply.callNotFound();
      return reply.code(201).send(job);
    },
  );

  app.get(
    '/jobs',
    {
      schema: {
        tags: ['jobs'],
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(25),
          queueId: z.string().uuid().optional(),
        }),
        response: { 200: z.array(RedriveJobSchema) },
      },
    },
    async (req) => listJobs(req.query.limit, req.query.queueId),
  );

  app.get(
    '/jobs/:id',
    {
      schema: {
        tags: ['jobs'],
        params: z.object({ id: z.string().uuid() }),
        response: { 200: RedriveJobSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const job = await getJob(req.params.id);
      if (!job) return reply.callNotFound();
      return job;
    },
  );

  app.post(
    '/jobs/:id/kill',
    {
      schema: {
        tags: ['jobs'],
        params: z.object({ id: z.string().uuid() }),
        response: { 200: RedriveJobSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const job = await killJob(req.params.id);
      if (!job) return reply.callNotFound();
      return job;
    },
  );
}
