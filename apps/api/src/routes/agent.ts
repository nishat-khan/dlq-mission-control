import {
  AgentEntitySchema,
  EntityCompletenessSchema,
  ErrorEnvelopeSchema,
  PatchSummaryTaskSchema,
  SummaryTaskSchema,
} from '@dlq/shared';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pool } from '../db/index.js';
import { entityCompleteness, listAgentEntities } from '../services/entities.js';
import { createTask, listTasks, patchTask } from '../services/tasks.js';

export async function agentRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/entities',
    {
      schema: { tags: ['agent'], response: { 200: z.array(AgentEntitySchema) } },
    },
    async () => listAgentEntities(),
  );

  app.get(
    '/entities/:key/completeness',
    {
      schema: {
        tags: ['agent'],
        params: z.object({ key: z.string() }),
        response: { 200: EntityCompletenessSchema },
      },
    },
    async (req) => entityCompleteness(req.params.key),
  );

  app.get(
    '/agent/tasks',
    {
      schema: {
        tags: ['agent'],
        querystring: z.object({ states: z.string().optional() }), // csv
        response: { 200: z.array(SummaryTaskSchema) },
      },
    },
    async (req) => listTasks(req.query.states?.split(',')),
  );

  app.post(
    '/agent/tasks',
    {
      schema: {
        tags: ['agent'],
        body: z.object({ entityKey: z.string().min(1) }),
        response: { 201: SummaryTaskSchema },
      },
    },
    async (req, reply) => reply.code(201).send(await createTask(req.body.entityKey)),
  );

  app.patch(
    '/agent/tasks/:id',
    {
      schema: {
        tags: ['agent'],
        params: z.object({ id: z.string().uuid() }),
        body: PatchSummaryTaskSchema,
        response: { 200: SummaryTaskSchema, 404: ErrorEnvelopeSchema },
      },
    },
    async (req, reply) => {
      const task = await patchTask(req.params.id, req.body);
      if (!task) return reply.callNotFound();
      return task;
    },
  );

  // Component heartbeat, so the agent stays an API consumer end-to-end.
  app.post(
    '/status/:component',
    {
      schema: {
        tags: ['agent'],
        params: z.object({ component: z.string().min(1) }),
        body: z.record(z.unknown()).optional(),
        response: { 200: z.object({ ok: z.boolean() }) },
      },
    },
    async (req) => {
      await pool.query(
        `INSERT INTO runtime_status (component, last_seen, details)
         VALUES ($1, now(), $2)
         ON CONFLICT (component) DO UPDATE SET last_seen = now(), details = $2`,
        [req.params.component, JSON.stringify(req.body ?? {})],
      );
      return { ok: true };
    },
  );
}
