'use client';

import type { DepthSample } from '@dlq/shared';
import { useState } from 'react';

// Series colors: categorical slots 1+2 (dark mode), validated on #18181b
// (CVD ΔE 69.8, contrast ≥ 3:1). Identity is also carried by the labeled
// stat dots next to the chart — never by color alone.
export const SERIES = {
  main: '#3987e5',
  dlq: '#199e70',
} as const;

const W = 220;
const H = 48;
const PAD = 4;

/** Two-series depth sparkline (main + DLQ) with a crosshair hover tooltip. */
export function Sparkline({ samples }: { samples: DepthSample[] }) {
  const [hover, setHover] = useState<number | null>(null);

  if (samples.length < 2) {
    return (
      <div className="flex h-12 items-center text-xs text-zinc-500">
        collecting depth samples…
      </div>
    );
  }

  const max = Math.max(1, ...samples.map((s) => Math.max(s.mainDepth, s.dlqDepth)));
  const x = (i: number) => PAD + (i / (samples.length - 1)) * (W - 2 * PAD);
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const path = (get: (s: DepthSample) => number) =>
    samples.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(get(s)).toFixed(1)}`).join(' ');

  const idx = hover === null ? null : Math.min(samples.length - 1, Math.max(0, hover));
  const at = idx === null ? null : (samples[idx] ?? null);

  return (
    <div className="relative">
      <svg
        width={W}
        height={H}
        role="img"
        aria-label="Queue depth over time (main and DLQ)"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const rel = (e.clientX - rect.left - PAD) / (W - 2 * PAD);
          setHover(Math.round(rel * (samples.length - 1)));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {/* recessive baseline */}
        <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="#2c2c2a" strokeWidth={1} />
        <path d={path((s) => s.mainDepth)} fill="none" stroke={SERIES.main} strokeWidth={2} />
        <path d={path((s) => s.dlqDepth)} fill="none" stroke={SERIES.dlq} strokeWidth={2} />
        {at !== null && idx !== null && (
          <g>
            <line x1={x(idx)} y1={PAD} x2={x(idx)} y2={H - PAD} stroke="#52514e" strokeWidth={1} />
            <circle cx={x(idx)} cy={y(at.mainDepth)} r={3} fill={SERIES.main} stroke="#18181b" strokeWidth={2} />
            <circle cx={x(idx)} cy={y(at.dlqDepth)} r={3} fill={SERIES.dlq} stroke="#18181b" strokeWidth={2} />
          </g>
        )}
      </svg>
      {at !== null && (
        <div className="pointer-events-none absolute -top-9 left-0 z-10 rounded border border-white/10 bg-zinc-800 px-2 py-1 text-[11px] whitespace-nowrap text-zinc-200 shadow">
          main {at.mainDepth} · dlq {at.dlqDepth} ·{' '}
          {new Date(at.ts).toLocaleTimeString([], { hour12: false })}
        </div>
      )}
    </div>
  );
}

/** Labeled stat value with its series dot — doubles as the sparkline legend. */
export function DepthStat({
  label,
  value,
  color,
}: {
  label: string;
  value: number | null;
  color: string;
}) {
  return (
    <span className="flex items-center gap-1.5 text-sm text-zinc-300">
      <span className="inline-block h-2 w-2 rounded-full" style={{ background: color }} />
      <span className="text-zinc-400">{label}</span>
      <span className="font-semibold tabular-nums text-zinc-100">{value ?? '—'}</span>
    </span>
  );
}
