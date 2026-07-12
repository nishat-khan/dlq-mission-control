'use client';

import type { PeekedMessage, QueuePolicy, QueueWithDepth, RedriveJob } from '@dlq/shared';
import { use, useCallback, useEffect, useState } from 'react';
import { JobProgress } from '../../../components/JobProgress';
import { DepthStat, SERIES, Sparkline } from '../../../components/Sparkline';
import { Badge, Button, Card } from '../../../components/ui';
import { api } from '../../../lib/api';
import { useLive } from '../../../lib/useLive';

export default function QueueDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [queue, setQueue] = useState<QueueWithDepth | null>(null);
  const [messages, setMessages] = useState<PeekedMessage[] | null>(null);
  const [jobs, setJobs] = useState<RedriveJob[]>([]);
  const [rate, setRate] = useState<string>('');
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [policyDraft, setPolicyDraft] = useState<QueuePolicy | null>(null);

  const refresh = useCallback(() => {
    api.queue(id).then((q) => {
      setQueue(q);
      setPolicyDraft((d) => d ?? q.policy);
    }).catch((err: Error) => setNotice(err.message));
    api.jobs(id).then(setJobs).catch(() => {});
  }, [id]);

  const peek = useCallback(() => {
    setMessages(null);
    api.peek(id).then(setMessages).catch((err: Error) => setNotice(err.message));
  }, [id]);

  useEffect(() => {
    refresh();
    peek();
  }, [refresh, peek]);

  useLive((event) => {
    if (event.type === 'depth' && event.sample.queueId === id && queue) {
      setQueue({
        ...queue,
        mainDepth: event.sample.mainDepth,
        dlqDepth: event.sample.dlqDepth,
        inAlarm: event.sample.dlqDepth >= queue.policy.dlqAlarmDepth,
        recentSamples: [...queue.recentSamples.slice(-59), event.sample],
      });
    }
    if (event.type === 'job' && event.job.queueId === id) {
      setJobs((prev) => {
        const rest = prev.filter((j) => j.id !== event.job.id);
        return [event.job, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    }
  });

  const act = async (fn: () => Promise<unknown>) => {
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  if (!queue) return <p className="text-zinc-400">loading queue…</p>;
  const activeJob = jobs.find((j) => j.state === 'running' || j.state === 'pending');

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-3 text-xl font-semibold">
          {queue.name}
          {queue.inAlarm && <Badge tone="critical">▲ DLQ alarm</Badge>}
        </h1>
        {notice && (
          <p role="alert" className="text-sm" style={{ color: '#ec835a' }}>
            {notice}
          </p>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-400">Live depth</h2>
          <div className="flex items-end justify-between gap-4">
            <div className="space-y-1.5">
              <DepthStat label="main" value={queue.mainDepth} color={SERIES.main} />
              <DepthStat label="dlq" value={queue.dlqDepth} color={SERIES.dlq} />
            </div>
            <Sparkline samples={queue.recentSamples} />
          </div>
        </Card>

        <Card className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-400">Declarative policy</h2>
          {policyDraft && (
            <div className="space-y-2 text-sm">
              <label className="flex items-center justify-between gap-2">
                <span>Auto-redrive (reconciler)</span>
                <input
                  type="checkbox"
                  checked={policyDraft.autoRedrive}
                  onChange={(e) => setPolicyDraft({ ...policyDraft, autoRedrive: e.target.checked })}
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                <span>Redrive rate (msg/s)</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={policyDraft.redriveRatePerSec}
                  onChange={(e) =>
                    setPolicyDraft({ ...policyDraft, redriveRatePerSec: Number(e.target.value) })
                  }
                  className="w-20 rounded border border-white/15 bg-zinc-800 px-2 py-1 text-right"
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                <span>DLQ alarm depth</span>
                <input
                  type="number"
                  min={1}
                  value={policyDraft.dlqAlarmDepth}
                  onChange={(e) =>
                    setPolicyDraft({ ...policyDraft, dlqAlarmDepth: Number(e.target.value) })
                  }
                  className="w-20 rounded border border-white/15 bg-zinc-800 px-2 py-1 text-right"
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                <span>Quarantine after N redrives</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={policyDraft.quarantineAfterAttempts}
                  onChange={(e) =>
                    setPolicyDraft({ ...policyDraft, quarantineAfterAttempts: Number(e.target.value) })
                  }
                  className="w-20 rounded border border-white/15 bg-zinc-800 px-2 py-1 text-right"
                />
              </label>
              <div className="pt-1">
                <Button
                  variant="primary"
                  onClick={() =>
                    act(async () => {
                      await api.patchPolicy(id, policyDraft);
                      refresh();
                    })
                  }
                >
                  Save policy
                </Button>
              </div>
            </div>
          )}
        </Card>

        <Card className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-400">Redrive</h2>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={100}
              placeholder={`${queue.policy.redriveRatePerSec} (policy)`}
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className="w-28 rounded border border-white/15 bg-zinc-800 px-2 py-1.5 text-sm"
              aria-label="redrive rate override"
            />
            <Button
              variant="primary"
              disabled={!!activeJob || (queue.dlqDepth ?? 0) === 0}
              onClick={() =>
                act(() => api.startRedrive(id, rate ? Number(rate) : undefined))
              }
            >
              Start redrive
            </Button>
          </div>
          <p className="text-xs text-zinc-500">
            Rate-limited, journaled, crash-resumable. Kill the worker mid-run and restart it —
            the job resumes without double-redriving.
          </p>
          {activeJob && (
            <JobProgress job={activeJob} onKill={(jid) => act(() => api.killJob(jid))} />
          )}
        </Card>
      </div>

      <Card className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-zinc-400">
            Dead letters {messages && <span>({messages.length} peeked)</span>}
          </h2>
          <Button onClick={peek}>Refresh peek</Button>
        </div>
        {!messages && <p className="text-sm text-zinc-500">peeking…</p>}
        {messages && messages.length === 0 && (
          <p className="text-sm text-zinc-500">DLQ is empty. The reconciler thanks you.</p>
        )}
        {messages && messages.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-xs text-zinc-500">
                <th className="py-1.5 pr-2 font-medium">Preview</th>
                <th className="py-1.5 pr-2 font-medium">Error</th>
                <th className="py-1.5 pr-2 font-medium">Receives</th>
                <th className="py-1.5 pr-2 font-medium">Redrives</th>
                <th className="py-1.5 font-medium">Dead-lettered</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((m) => (
                <>
                  <tr
                    key={m.messageId}
                    onClick={() => setExpanded(expanded === m.messageId ? null : m.messageId)}
                    className="cursor-pointer border-b border-white/5 hover:bg-white/5"
                  >
                    <td className="py-2 pr-2">{m.preview.title}</td>
                    <td className="py-2 pr-2">
                      {m.preview.errorCode ? (
                        <Badge tone="serious">{m.preview.errorCode}</Badge>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-2 tabular-nums">{m.receiveCount ?? '—'}</td>
                    <td className="py-2 pr-2 tabular-nums">{m.attempts}</td>
                    <td className="py-2 text-zinc-400">
                      {m.sentAt ? new Date(m.sentAt).toLocaleTimeString([], { hour12: false }) : '—'}
                    </td>
                  </tr>
                  {expanded === m.messageId && (
                    <tr key={`${m.messageId}-body`} className="border-b border-white/5 bg-zinc-950/60">
                      <td colSpan={5} className="p-3">
                        <p className="mb-1 text-xs text-zinc-500">
                          {m.preview.detail} · fingerprint {m.fingerprint.slice(0, 12)}…
                        </p>
                        <pre className="overflow-x-auto rounded bg-zinc-950 p-3 text-xs text-zinc-300">
                          {m.body}
                        </pre>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card className="space-y-4">
        <h2 className="text-sm font-medium text-zinc-400">Job history</h2>
        {jobs.length === 0 && <p className="text-sm text-zinc-500">no redrive jobs yet</p>}
        {jobs.map((j) => (
          <div key={j.id} className="border-b border-white/5 pb-3 last:border-b-0 last:pb-0">
            <JobProgress job={j} onKill={(jid) => act(() => api.killJob(jid))} />
          </div>
        ))}
      </Card>
    </div>
  );
}
