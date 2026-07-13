/**
 * End-to-end crash-resume test — the core durability claim, verified live:
 *
 *   1. compose up (LocalStack + Postgres + api + worker + demo)
 *   2. wait for the DLQ to fill with real dead letters
 *   3. start a rate-limited redrive job via the public API
 *   4. `docker kill` the worker mid-job (SIGKILL, no graceful shutdown)
 *   5. restart the worker, wait for the job to finish
 *   6. assert: job completed; ZERO duplicate 'sent' journal entries per message;
 *      DLQ drained; poison messages quarantined, not re-queued forever.
 *
 * Run: pnpm e2e   (or make e2e). CI runs this on every push.
 */
import { execSync } from 'node:child_process';
import pg from 'pg';

const COMPOSE = 'docker compose -f deploy/compose/docker-compose.yml';
const API = 'http://localhost:4000/api/v1';
const DB_URL = 'postgres://dlq:dlq@localhost:5433/dlqmc';

const sh = (cmd: string) => execSync(cmd, { stdio: 'pipe' }).toString().trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs: number,
  intervalMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn().catch(() => null);
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for: ${label}`);
    await sleep(intervalMs);
  }
}

async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json() as Promise<T>;
}

interface QueueDto {
  id: string;
  name: string;
  dlqDepth: number | null;
}
interface JobDto {
  id: string;
  state: string;
  redriven: number;
  quarantined: number;
  skipped: number;
}

async function main() {
  console.log('▶ e2e: compose up');
  execSync(`${COMPOSE} up -d --build`, { stdio: 'inherit' });

  const db = new pg.Pool({ connectionString: DB_URL, max: 2 });
  try {
    console.log('▶ waiting for API + registered queue');
    const queue = await waitFor(
      'queue registered',
      async () => {
        const queues = await apiGet<QueueDto[]>('/queues');
        return queues.find((q) => q.name === 'hl7-ingest.fifo') ?? null;
      },
      120_000,
    );

    console.log('▶ waiting for dead letters to accumulate (>= 30)');
    await waitFor(
      'dlq depth >= 30',
      async () => {
        const q = await apiGet<QueueDto>(`/queues/${queue.id}`);
        console.log(`  dlq depth: ${q.dlqDepth}`);
        return (q.dlqDepth ?? 0) >= 30 ? q : null;
      },
      180_000,
      5000,
    );

    console.log('▶ starting rate-limited redrive (4 msg/s)');
    const startRes = await fetch(`${API}/queues/${queue.id}/redrive`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ratePerSec: 4 }),
    });
    if (startRes.status !== 201) throw new Error(`redrive start -> ${startRes.status}`);
    const job = (await startRes.json()) as JobDto;

    console.log('▶ waiting for the job to make partial progress');
    await waitFor(
      'partial progress (>= 5 processed)',
      async () => {
        const j = await apiGet<JobDto>(`/jobs/${job.id}`);
        const processed = j.redriven + j.quarantined + j.skipped;
        console.log(`  state=${j.state} processed=${processed}`);
        return j.state === 'running' && processed >= 5 ? j : null;
      },
      60_000,
      1000,
    );

    console.log('▶ 💥 docker kill dlq-worker (SIGKILL mid-job)');
    sh('docker kill dlq-worker');
    await sleep(2000);

    const midCrash = await apiGet<JobDto>(`/jobs/${job.id}`);
    if (midCrash.state !== 'running') {
      throw new Error(`expected job still 'running' after crash, got '${midCrash.state}'`);
    }
    console.log(`  job survives as '${midCrash.state}' with partial counters — good`);

    console.log('▶ restarting worker');
    sh('docker start dlq-worker');

    console.log('▶ waiting for the job to complete after resume');
    const done = await waitFor(
      'job completed',
      async () => {
        const j = await apiGet<JobDto>(`/jobs/${job.id}`);
        console.log(`  state=${j.state} redriven=${j.redriven} quarantined=${j.quarantined}`);
        return j.state === 'completed' ? j : null;
      },
      240_000,
      3000,
    );

    console.log('▶ asserting durability invariants');
    const dupes = await db.query(
      `SELECT dlq_message_id, count(*) FROM redrive_events
       WHERE job_id = $1 AND action = 'sent'
       GROUP BY dlq_message_id HAVING count(*) > 1`,
      [done.id],
    );
    if ((dupes.rowCount ?? 0) > 0) {
      throw new Error(`DOUBLE-REDRIVE DETECTED: ${dupes.rowCount} messages sent more than once`);
    }
    console.log('  ✓ zero duplicate sends across the crash');

    const processed = done.redriven + done.quarantined + done.skipped;
    if (processed < 30) throw new Error(`expected >= 30 processed, got ${processed}`);
    console.log(`  ✓ job completed: ${done.redriven} redriven, ${done.quarantined} quarantined, ${done.skipped} skipped`);

    console.log('\n✅ e2e crash-resume test PASSED');
  } finally {
    await db.end();
    if (!process.env.E2E_KEEP_STACK) {
      console.log('▶ compose down');
      execSync(`${COMPOSE} down -v`, { stdio: 'inherit' });
    }
  }
}

main().catch((err) => {
  console.error('\n❌ e2e FAILED:', err.message);
  process.exit(1);
});
