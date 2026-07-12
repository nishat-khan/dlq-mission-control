import { buildApp } from './app.js';
import { migrateDb } from './db/index.js';
import { bootstrapQueues } from './services/queues.js';

const PORT = Number(process.env.PORT ?? '4000');

async function main() {
  await migrateDb();
  const app = await buildApp();
  await app.listen({ port: PORT, host: '0.0.0.0' });
  // After listen: bootstrap is idempotent and retries while LocalStack boots,
  // so a slow queue init never blocks health checks.
  bootstrapQueues().catch((err) => app.log.error(err, 'queue bootstrap failed'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
