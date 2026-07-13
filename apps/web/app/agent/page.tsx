'use client';

import type { AgentEntity, SummaryTask, SummaryTaskState } from '@dlq/shared';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, STATUS, timeAgo } from '../../components/ui';
import { API_URL } from '../../lib/api';
import { useLive } from '../../lib/useLive';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    ...init,
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<T>;
}

function TaskStateBadge({ state }: { state: SummaryTaskState }) {
  switch (state) {
    case 'pending':
      return <Badge tone="neutral">⏳ pending</Badge>;
    case 'blocked':
      return <Badge tone="warning">⛔ blocked on DLQ</Badge>;
    case 'summarizing':
      return (
        <Badge tone="info">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" /> summarizing
        </Badge>
      );
    case 'complete':
      return <Badge tone="good">✓ complete</Badge>;
    case 'complete_with_gaps':
      return <Badge tone="serious">✓ complete — with disclosed gaps</Badge>;
    case 'failed':
      return <Badge tone="critical">✗ failed</Badge>;
  }
}

export default function AgentPage() {
  const [entities, setEntities] = useState<AgentEntity[]>([]);
  const [tasks, setTasks] = useState<SummaryTask[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    request<AgentEntity[]>('/entities').then(setEntities).catch(() => {});
    request<SummaryTask[]>('/agent/tasks').then(setTasks).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 10000);
    return () => clearInterval(t);
  }, [refresh]);

  useLive((event) => {
    if (event.type === 'task') {
      setTasks((prev) => {
        const rest = prev.filter((t) => t.id !== event.task.id);
        return [event.task, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    }
    if (event.type === 'quarantine') refresh();
  });

  const requestSummary = async (entityKey: string) => {
    setNotice(null);
    try {
      await request('/agent/tasks', { method: 'POST', body: JSON.stringify({ entityKey }) });
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Summarizer Agent</h1>
        {notice && (
          <p role="alert" className="text-sm" style={{ color: '#ec835a' }}>
            {notice}
          </p>
        )}
      </div>
      <p className="max-w-3xl text-sm text-zinc-500">
        A downstream AI agent that summarizes patient event histories. It is a governed API
        consumer: before summarizing it checks entity <em>completeness</em> — if messages for a
        patient are dead-lettered, the task <strong>blocks</strong> and shows exactly what it is
        waiting on. Discarded/quarantined messages become <strong>disclosed gaps</strong>, never
        silent omissions.
      </p>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <h2 className="mb-2 text-sm font-medium text-zinc-400">Entities (patients)</h2>
          <div className="max-h-[28rem] overflow-y-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-zinc-900">
                <tr className="border-b border-white/10 text-xs text-zinc-500">
                  <th className="py-1.5 pr-2 font-medium">Entity</th>
                  <th className="py-1.5 pr-2 font-medium">Events</th>
                  <th className="py-1.5 pr-2 font-medium">Blocking</th>
                  <th className="py-1.5 font-medium" />
                </tr>
              </thead>
              <tbody>
                {entities.map((e) => (
                  <tr key={e.entityKey} className="border-b border-white/5">
                    <td className="py-1.5 pr-2 font-mono text-xs">{e.entityKey}</td>
                    <td className="py-1.5 pr-2 tabular-nums">{e.eventCount}</td>
                    <td className="py-1.5 pr-2">
                      {e.blockingCount > 0 ? (
                        <span className="tabular-nums" style={{ color: STATUS.warning }}>
                          ▲ {e.blockingCount}
                        </span>
                      ) : e.abandonedCount > 0 ? (
                        <span className="tabular-nums" style={{ color: STATUS.serious }}>
                          {e.abandonedCount} gap{e.abandonedCount === 1 ? '' : 's'}
                        </span>
                      ) : (
                        <span style={{ color: STATUS.good }}>✓</span>
                      )}
                    </td>
                    <td className="py-1.5 text-right">
                      <Button onClick={() => requestSummary(e.entityKey)}>Summarize</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {entities.length === 0 && (
              <p className="py-4 text-sm text-zinc-500">no entities observed yet</p>
            )}
          </div>
        </Card>

        <div className="space-y-4 lg:col-span-3">
          {tasks.length === 0 && (
            <Card>
              <p className="text-sm text-zinc-500">
                No summary tasks yet — request one from the entity list.
              </p>
            </Card>
          )}
          {tasks.map((task) => (
            <Card key={task.id} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-sm">{task.entityKey}</span>
                <div className="flex items-center gap-2 text-xs text-zinc-500">
                  <TaskStateBadge state={task.state} />
                  <span>{timeAgo(task.updatedAt)}</span>
                </div>
              </div>

              {task.state === 'blocked' && task.blockedOn && (
                <div className="rounded border border-white/10 bg-zinc-950/60 p-3 text-xs">
                  <p className="mb-1.5 font-medium" style={{ color: STATUS.warning }}>
                    Waiting on {task.blockedOn.length} unresolved message
                    {task.blockedOn.length === 1 ? '' : 's'} in the DLQ:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {task.blockedOn.map((b, i) => (
                      <span
                        key={i}
                        className="rounded border border-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                      >
                        {String(b.fingerprint).slice(0, 10)}… · {String(b.state)}
                        {b.errorCode ? ` · ${b.errorCode}` : ''}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-zinc-500">
                    Resolve via redrive (Queues) or discard (Quarantine) — discarding tells this
                    task to stop waiting and disclose the gap.
                  </p>
                </div>
              )}

              {task.summary && (
                <pre className="whitespace-pre-wrap rounded bg-zinc-950/60 p-3 font-sans text-sm text-zinc-200">
                  {task.summary}
                </pre>
              )}

              {task.state === 'complete_with_gaps' && task.gaps && (
                <div className="rounded border p-3 text-xs" style={{ borderColor: `${STATUS.serious}55` }}>
                  <p className="mb-1.5 font-medium" style={{ color: STATUS.serious }}>
                    Disclosed gaps ({task.gaps.length}) — abandoned messages excluded from this
                    summary:
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {task.gaps.map((g, i) => (
                      <span
                        key={i}
                        className="rounded border border-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                      >
                        {String(g.fingerprint).slice(0, 10)}…{g.errorCode ? ` · ${g.errorCode}` : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {task.error && (
                <p className="text-xs" style={{ color: STATUS.critical }}>
                  {task.error}
                </p>
              )}

              <p className="text-[11px] text-zinc-600">
                generator: {task.generator ?? '—'} · requested by {task.requestedBy} · audited as
                actor &lsquo;agent&rsquo;
              </p>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
