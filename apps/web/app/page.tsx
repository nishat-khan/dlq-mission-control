'use client';

import type { QueueWithDepth } from '@dlq/shared';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { DepthStat, SERIES, Sparkline } from '../components/Sparkline';
import { Badge, Button, Card } from '../components/ui';
import { api } from '../lib/api';
import { useLive } from '../lib/useLive';

export default function QueuesOverview() {
  const [queues, setQueues] = useState<QueueWithDepth[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.queues().then(setQueues).catch((err: Error) => setNotice(err.message));
  }, []);

  useEffect(refresh, [refresh]);

  useLive((event) => {
    if (event.type === 'depth') {
      setQueues((prev) =>
        prev
          ? prev.map((q) =>
              q.id === event.sample.queueId
                ? {
                    ...q,
                    mainDepth: event.sample.mainDepth,
                    dlqDepth: event.sample.dlqDepth,
                    inAlarm: event.sample.dlqDepth >= q.policy.dlqAlarmDepth,
                    recentSamples: [...q.recentSamples.slice(-59), event.sample],
                  }
                : q,
            )
          : prev,
      );
    }
    if (event.type === 'job') refresh();
  });

  const startRedrive = async (id: string) => {
    setNotice(null);
    try {
      await api.startRedrive(id);
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  if (!queues) return <p className="text-zinc-400">loading queues…</p>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Queues</h1>
        {notice && (
          <p role="alert" className="text-sm" style={{ color: '#ec835a' }}>
            {notice}
          </p>
        )}
      </div>

      {queues.length === 0 && (
        <Card>
          <p className="text-zinc-400">
            No queues registered yet — the API bootstraps the demo pair on first start.
          </p>
        </Card>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {queues.map((q) => (
          <Card key={q.id} className="space-y-3">
            <div className="flex items-center justify-between">
              <Link href={`/queues/${q.id}`} className="font-medium hover:underline">
                {q.name}
              </Link>
              <div className="flex gap-2">
                <Badge tone={q.policy.autoRedrive ? 'good' : 'neutral'}>
                  {q.policy.autoRedrive ? '⟳ auto-redrive' : 'manual'}
                </Badge>
                {q.inAlarm && <Badge tone="critical">▲ DLQ alarm</Badge>}
              </div>
            </div>

            <div className="flex items-end justify-between gap-4">
              <div className="space-y-1.5">
                <DepthStat label="main" value={q.mainDepth} color={SERIES.main} />
                <DepthStat label="dlq" value={q.dlqDepth} color={SERIES.dlq} />
              </div>
              <Sparkline samples={q.recentSamples} />
            </div>

            <div className="flex gap-2 border-t border-white/5 pt-3">
              <Link href={`/queues/${q.id}`}>
                <Button variant="primary">Inspect DLQ</Button>
              </Link>
              <Button onClick={() => startRedrive(q.id)} disabled={(q.dlqDepth ?? 0) === 0}>
                Redrive now
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
