'use client';

import type { QuarantineItem } from '@dlq/shared';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, timeAgo } from '../../components/ui';
import { api } from '../../lib/api';
import { useLive } from '../../lib/useLive';

const FILTERS = ['held', 'discarded', 'released', 'all'] as const;

export default function QuarantinePage() {
  const [items, setItems] = useState<QuarantineItem[] | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('held');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api
      .quarantine(filter === 'all' ? undefined : filter)
      .then(setItems)
      .catch((err: Error) => setNotice(err.message));
  }, [filter]);

  useEffect(refresh, [refresh]);
  useLive((event) => {
    if (event.type === 'quarantine') refresh();
  });

  const act = async (fn: () => Promise<unknown>) => {
    setNotice(null);
    try {
      await fn();
      refresh();
    } catch (err) {
      setNotice((err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Quarantine</h1>
        <div className="flex items-center gap-3">
          {notice && (
            <p role="alert" className="text-sm" style={{ color: '#ec835a' }}>
              {notice}
            </p>
          )}
          <div className="flex gap-1 rounded border border-white/10 p-0.5 text-xs">
            {FILTERS.map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`rounded px-2 py-1 capitalize ${
                  filter === f ? 'bg-white/10 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-sm text-zinc-500">
        Poison messages: payloads that kept dead-lettering after repeated redrives. The platform
        pulled them aside so the rest of the queue could drain.
      </p>

      <Card>
        {!items && <p className="text-sm text-zinc-500">loading…</p>}
        {items && items.length === 0 && (
          <p className="text-sm text-zinc-500">nothing in quarantine — a healthy sign.</p>
        )}
        {items && items.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 text-xs text-zinc-500">
                <th className="py-1.5 pr-2 font-medium">Preview</th>
                <th className="py-1.5 pr-2 font-medium">Error</th>
                <th className="py-1.5 pr-2 font-medium">Redrives</th>
                <th className="py-1.5 pr-2 font-medium">Status</th>
                <th className="py-1.5 pr-2 font-medium">Quarantined</th>
                <th className="py-1.5 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <>
                  <tr
                    key={item.id}
                    onClick={() => setExpanded(expanded === item.id ? null : item.id)}
                    className="cursor-pointer border-b border-white/5 hover:bg-white/5"
                  >
                    <td className="max-w-md truncate py-2 pr-2">{item.preview?.title ?? '—'}</td>
                    <td className="py-2 pr-2">
                      {item.preview?.errorCode ? (
                        <Badge tone="serious">{item.preview.errorCode}</Badge>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="py-2 pr-2 tabular-nums">{item.attempts}</td>
                    <td className="py-2 pr-2">
                      <Badge
                        tone={
                          item.status === 'held'
                            ? 'warning'
                            : item.status === 'released'
                              ? 'good'
                              : 'neutral'
                        }
                      >
                        {item.status}
                      </Badge>
                    </td>
                    <td className="py-2 pr-2 text-zinc-400">{timeAgo(item.createdAt)}</td>
                    <td className="py-2">
                      {item.status === 'held' && (
                        <span className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                          <Button onClick={() => act(() => api.redriveOnce(item.id))}>
                            Redrive once
                          </Button>
                          <Button variant="danger" onClick={() => act(() => api.discard(item.id))}>
                            Discard
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                  {expanded === item.id && (
                    <tr key={`${item.id}-body`} className="border-b border-white/5 bg-zinc-950/60">
                      <td colSpan={6} className="p-3">
                        <p className="mb-1 text-xs text-zinc-500">
                          {item.reason} · fingerprint {item.fingerprint.slice(0, 12)}…
                        </p>
                        <pre className="overflow-x-auto rounded bg-zinc-950 p-3 text-xs text-zinc-300">
                          {item.body}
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
    </div>
  );
}
