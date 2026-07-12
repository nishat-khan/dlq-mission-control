import { AuditEntrySchema, RuntimeStatusSchema } from '@dlq/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { db, schema } from '../db/index.js';
import { listAudit } from '../services/audit.js';
import { addSseClient } from '../sse.js';

export async function opsRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/audit',
    {
      schema: {
        tags: ['ops'],
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
        response: { 200: z.array(AuditEntrySchema) },
      },
    },
    async (req) => listAudit(req.query.limit),
  );

  app.get(
    '/status',
    {
      schema: {
        tags: ['ops'],
        response: { 200: z.array(RuntimeStatusSchema) },
      },
    },
    async () => {
      const rows = await db.select().from(schema.runtimeStatus);
      return rows.map((r) => ({
        component: r.component,
        lastSeen: r.lastSeen.toISOString(),
        details: r.details ?? null,
      }));
    },
  );

  // Live event stream (SSE). Uses the raw response: exempt from serializers.
  app.get('/events', { schema: { tags: ['ops'], hide: true } }, (req, reply) => {
    addSseClient(reply.raw);
    req.raw.on('close', () => reply.raw.end());
  });
}
