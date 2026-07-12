import { createServer } from 'node:http';
import pino from 'pino';
import { heartbeat, pool, waitForSchema } from './db.js';
import { runJob } from './executor.js';
import { claimNextJob } from './jobs.js';
import { registry } from './metrics.js';
import { reconcilerLoop } from './reconciler.js';

const log = pino({ name: 'worker' });
const OPS_PORT = Number(process.env.OPS_PORT ?? '4001');

let running = true;
let currentJobId: string | null = null;

/** Minimal ops surface: k8s probes hit this; /metrics lands with observability. */
const ops = createServer(async (req, res) => {
  if (req.url === '/metrics') {
    const body = await registry.metrics();
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(body);
    return;
  }
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (req.url === '/readyz') {
    try {
      await pool.query('select 1');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ready' }));
    } catch {
      res.writeHead(503);
      res.end();
    }
    return;
  }
  res.writeHead(404);
  res.end();
});

async function main() {
  ops.listen(OPS_PORT, () => log.info({ port: OPS_PORT }, 'ops server up'));
  await waitForSchema();
  log.info('schema ready, entering job loop');

  process.on('SIGTERM', () => (running = false));
  process.on('SIGINT', () => (running = false));

  // Reconciler ticks independently of (possibly long-running) redrive jobs.
  void reconcilerLoop(() => running);

  while (running) {
    await heartbeat('worker', { currentJobId });
    const job = await claimNextJob();
    if (!job) {
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }
    currentJobId = job.id;
    try {
      await runJob(job);
    } catch (err) {
      log.error({ err, jobId: job.id }, 'job crashed at the job level');
      await pool.query(
        `UPDATE redrive_jobs SET state = 'failed', error = $2, finished_at = now() WHERE id = $1`,
        [job.id, err instanceof Error ? err.message : String(err)],
      );
    } finally {
      currentJobId = null;
    }
  }
  await pool.end();
  process.exit(0);
}

main().catch((err) => {
  log.error(err, 'worker crashed');
  process.exit(1);
});
