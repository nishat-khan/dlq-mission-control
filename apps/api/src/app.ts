import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { pool } from './db/index.js';
import { httpDuration, registry } from './metrics.js';
import { agentRoutes } from './routes/agent.js';
import { jobRoutes } from './routes/jobs.js';
import { opsRoutes } from './routes/ops.js';
import { quarantineRoutes } from './routes/quarantine.js';
import { queueRoutes } from './routes/queues.js';
import { startSseBridge } from './sse.js';

export async function buildApp() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, { origin: true });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'DLQ Mission Control API',
        description: 'Control plane for SQS dead-letter queue health',
        version: '0.1.0',
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Consistent error envelope: { error: { message, statusCode, code? } }
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, _req, reply) => {
    const statusCode = err.validation ? 400 : (err.statusCode ?? 500);
    if (statusCode >= 500) app.log.error(err);
    reply.code(statusCode).send({
      error: { message: err.message, statusCode, code: err.code },
    });
  });
  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ error: { message: 'not found', statusCode: 404 } });
  });

  app.addHook('onResponse', (req, reply, done) => {
    httpDuration.observe(
      { method: req.method, route: req.routeOptions.url ?? 'unknown', status: reply.statusCode },
      reply.elapsedTime / 1000,
    );
    done();
  });

  app.get('/metrics', async (_req, reply) => {
    reply.type('text/plain');
    return registry.metrics();
  });

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ error: { message: 'database unreachable', statusCode: 503 } });
    }
  });

  await app.register(queueRoutes, { prefix: '/api/v1' });
  await app.register(jobRoutes, { prefix: '/api/v1' });
  await app.register(quarantineRoutes, { prefix: '/api/v1' });
  await app.register(opsRoutes, { prefix: '/api/v1' });
  await app.register(agentRoutes, { prefix: '/api/v1' });

  await startSseBridge();

  return app;
}
