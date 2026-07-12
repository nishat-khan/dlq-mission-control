'use client';

import type { RedriveJob } from '@dlq/shared';
import { Button, JobStateBadge, STATUS, timeAgo } from './ui';

const SEGMENTS = [
  { key: 'redriven', label: 'redriven', color: STATUS.good },
  { key: 'quarantined', label: 'quarantined', color: STATUS.serious },
  { key: 'skipped', label: 'skipped', color: STATUS.warning },
] as const;

/** Live redrive job progress: outcome-segmented bar + labeled counts. */
export function JobProgress({ job, onKill }: { job: RedriveJob; onKill?: (id: string) => void }) {
  const processed = job.redriven + job.quarantined + job.skipped;
  const total = Math.max(job.totalEstimate, processed, 1);
  const active = job.state === 'running' || job.state === 'pending';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <JobStateBadge state={job.state} />
          <span className="text-zinc-400">
            {processed}/{job.totalEstimate || '?'} · rate {job.ratePerSec}/s · by {job.requestedBy}{' '}
            · {timeAgo(job.createdAt)}
          </span>
        </div>
        {active && onKill && (
          <Button variant="danger" onClick={() => onKill(job.id)}>
            Kill
          </Button>
        )}
      </div>

      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-zinc-800">
        {SEGMENTS.map(({ key, color }) => {
          const share = (job[key] / total) * 100;
          return share > 0 ? (
            // 2px surface gap between adjacent fills (border on the right edge)
            <div
              key={key}
              className="border-r-2 border-zinc-900 last:border-r-0"
              style={{ width: `${share}%`, background: color }}
            />
          ) : null;
        })}
      </div>

      <div className="flex flex-wrap gap-4 text-xs text-zinc-400">
        {SEGMENTS.map(({ key, label, color }) => (
          <span key={key} className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: color }} />
            {label} <span className="font-semibold tabular-nums text-zinc-200">{job[key]}</span>
          </span>
        ))}
        {job.failed > 0 && (
          <span className="flex items-center gap-1.5" style={{ color: STATUS.critical }}>
            ⚠ transient failures <span className="font-semibold tabular-nums">{job.failed}</span>
          </span>
        )}
        {job.error && <span style={{ color: STATUS.critical }}>error: {job.error}</span>}
      </div>
    </div>
  );
}
