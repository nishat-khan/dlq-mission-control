'use client';

import type { AuditEntry, RedriveJob, RuntimeStatus } from '@dlq/shared';
import { useCallback, useEffect, useState } from 'react';
import { JobProgress } from '../../components/JobProgress';
import { Badge, Card, timeAgo } from '../../components/ui';
import { api, API_URL } from '../../lib/api';
import { useLive } from '../../lib/useLive';

export default function OpsPage() {
  const [status, setStatus] = useState<RuntimeStatus[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [jobs, setJobs] = useState<RedriveJob[]>([]);

  const refresh = useCallback(() => {
    api.status().then(setStatus).catch(() => {});
    api.audit().then(setAudit).catch(() => {});
    api.jobs().then(setJobs).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 10000);
    return () => clearInterval(t);
  }, [refresh]);

  useLive((event) => {
    if (event.type === 'job') refresh();
  });

  const fresh = (iso: string) => Date.now() - new Date(iso).getTime() < 30_000;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Ops</h1>

      <div className="grid gap-4 md:grid-cols-3">
        {['worker', 'reconciler'].map((component) => {
          const s = status.find((r) => r.component === component);
          const ok = s && fresh(s.lastSeen);
          return (
            <Card key={component} className="space-y-1">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium capitalize">{component}</h2>
                <Badge tone={ok ? 'good' : 'critical'}>
                  {ok ? '● healthy' : '✗ stale / down'}
                </Badge>
              </div>
              <p className="text-xs text-zinc-500">
                {s ? `heartbeat ${timeAgo(s.lastSeen)}` : 'no heartbeat recorded yet'}
              </p>
            </Card>
          );
        })}
        <Card className="space-y-1">
          <h2 className="text-sm font-medium">Surfaces</h2>
          <p className="text-xs text-zinc-500">
            <a className="underline hover:text-zinc-300" href={`${API_URL}/docs`} target="_blank" rel="noreferrer">
              OpenAPI docs
            </a>{' '}
            ·{' '}
            <a className="underline hover:text-zinc-300" href={`${API_URL}/metrics`} target="_blank" rel="noreferrer">
              api /metrics
            </a>{' '}
            ·{' '}
            <a className="underline hover:text-zinc-300" href={`${API_URL}/healthz`} target="_blank" rel="noreferrer">
              healthz
            </a>
          </p>
        </Card>
      </div>

      <Card className="space-y-4">
        <h2 className="text-sm font-medium text-zinc-400">Recent jobs (all queues)</h2>
        {jobs.length === 0 && <p className="text-sm text-zinc-500">no jobs yet</p>}
        {jobs.slice(0, 5).map((j) => (
          <div key={j.id} className="border-b border-white/5 pb-3 last:border-b-0 last:pb-0">
            <p className="mb-1 text-xs text-zinc-500">{j.queueName}</p>
            <JobProgress job={j} />
          </div>
        ))}
      </Card>

      <Card>
        <h2 className="mb-2 text-sm font-medium text-zinc-400">Audit log</h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/10 text-xs text-zinc-500">
              <th className="py-1.5 pr-2 font-medium">Actor</th>
              <th className="py-1.5 pr-2 font-medium">Action</th>
              <th className="py-1.5 pr-2 font-medium">Target</th>
              <th className="py-1.5 pr-2 font-medium">Details</th>
              <th className="py-1.5 font-medium">When</th>
            </tr>
          </thead>
          <tbody>
            {audit.map((entry) => (
              <tr key={entry.id} className="border-b border-white/5">
                <td className="py-1.5 pr-2">
                  <Badge tone={entry.actor === 'reconciler' ? 'info' : 'neutral'}>{entry.actor}</Badge>
                </td>
                <td className="py-1.5 pr-2 font-mono text-xs">{entry.action}</td>
                <td className="py-1.5 pr-2 font-mono text-xs text-zinc-400">
                  {entry.targetType} {entry.targetId.slice(0, 8)}
                </td>
                <td className="max-w-xs truncate py-1.5 pr-2 text-xs text-zinc-400">
                  {entry.details ? JSON.stringify(entry.details) : '—'}
                </td>
                <td className="py-1.5 text-xs text-zinc-400">{timeAgo(entry.ts)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
