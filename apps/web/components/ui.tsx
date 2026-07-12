'use client';

import type { JobState } from '@dlq/shared';

/** Status palette (reserved for states, never series identity). */
export const STATUS = {
  good: '#0ca30c',
  warning: '#fab219',
  serious: '#ec835a',
  critical: '#d03b3b',
} as const;

export function Badge({
  tone,
  children,
}: {
  tone: 'good' | 'warning' | 'serious' | 'critical' | 'neutral' | 'info';
  children: React.ReactNode;
}) {
  const color =
    tone === 'neutral' ? '#898781' : tone === 'info' ? '#3987e5' : STATUS[tone];
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
      style={{ color, borderColor: `${color}66` }}
    >
      {children}
    </span>
  );
}

export function JobStateBadge({ state }: { state: JobState }) {
  switch (state) {
    case 'running':
      return (
        <Badge tone="info">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" /> running
        </Badge>
      );
    case 'pending':
      return <Badge tone="neutral">⏳ pending</Badge>;
    case 'completed':
      return <Badge tone="good">✓ completed</Badge>;
    case 'killed':
      return <Badge tone="warning">⛔ killed</Badge>;
    case 'failed':
      return <Badge tone="critical">✗ failed</Badge>;
  }
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg border border-white/10 bg-zinc-900 p-4 ${className}`}>{children}</div>
  );
}

export function Button({
  onClick,
  children,
  variant = 'default',
  disabled,
}: {
  onClick?: () => void;
  children: React.ReactNode;
  variant?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
}) {
  const styles = {
    default: 'border-white/15 text-zinc-200 hover:bg-white/5',
    primary: 'border-[#3987e5]/60 text-[#7db4f0] hover:bg-[#3987e5]/10',
    danger: 'border-[#d03b3b]/60 text-[#e57373] hover:bg-[#d03b3b]/10',
  }[variant];
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded border px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  );
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}
