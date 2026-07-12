import type { ServerResponse } from 'node:http';
import pg from 'pg';

/**
 * Bridge: worker → pg NOTIFY 'dlq_events' → dedicated LISTEN connection →
 * every connected SSE client. Single API instance by design (see Non-Goals).
 */
const clients = new Set<ServerResponse>();
let listener: pg.Client | null = null;

export async function startSseBridge(): Promise<void> {
  listener = new pg.Client({
    connectionString: process.env.DATABASE_URL ?? 'postgres://dlq:dlq@localhost:5433/dlqmc',
  });
  await listener.connect();
  await listener.query('LISTEN dlq_events');
  listener.on('notification', (msg) => {
    if (!msg.payload) return;
    broadcast(msg.payload);
  });
  listener.on('error', (err) => {
    console.error('sse listener error, reconnecting', err);
    setTimeout(() => startSseBridge().catch(console.error), 2000);
  });

  // keep-alive comments so proxies do not cut idle streams
  setInterval(() => {
    for (const res of clients) res.write(': keep-alive\n\n');
  }, 15000).unref();
}

export function broadcast(json: string): void {
  for (const res of clients) res.write(`data: ${json}\n\n`);
}

export function addSseClient(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
  });
  res.write('data: {"type":"hello"}\n\n');
  clients.add(res);
  res.on('close', () => clients.delete(res));
}
