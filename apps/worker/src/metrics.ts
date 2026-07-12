import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const redriveMessages = new client.Counter({
  name: 'redrive_messages_total',
  help: 'Messages processed by redrive jobs, by outcome',
  labelNames: ['outcome'], // redriven | quarantined | skipped | failed
  registers: [registry],
});

export const reconcilerTicks = new client.Counter({
  name: 'reconciler_ticks_total',
  help: 'Reconciliation loop ticks',
  registers: [registry],
});

export const dlqDepth = new client.Gauge({
  name: 'dlq_depth',
  help: 'Visible DLQ depth per queue (sampled by the reconciler)',
  labelNames: ['queue'],
  registers: [registry],
});

export const mainDepth = new client.Gauge({
  name: 'main_queue_depth',
  help: 'Visible main queue depth per queue (sampled by the reconciler)',
  labelNames: ['queue'],
  registers: [registry],
});
