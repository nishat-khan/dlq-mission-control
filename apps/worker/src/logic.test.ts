import { describe, expect, it } from 'vitest';
import {
  decideMessage,
  foldCounters,
  shouldAutoRedrive,
  TokenBucket,
  type JournalAction,
} from './logic.js';

const set = (...actions: JournalAction[]) => new Set(actions);

describe('decideMessage — the crash-resume decision table', () => {
  it('fresh message under the threshold → resend', () => {
    expect(decideMessage(set(), 1, 2)).toEqual({ kind: 'resend' });
  });

  it('fresh message at the quarantine threshold → quarantine', () => {
    expect(decideMessage(set(), 2, 2)).toEqual({ kind: 'quarantine' });
    expect(decideMessage(set(), 5, 2)).toEqual({ kind: 'quarantine' });
  });

  it('crashed between send and delete → finish_delete, NEVER resend', () => {
    expect(decideMessage(set('sent'), 1, 2)).toEqual({ kind: 'finish_delete' });
    // even if attempts now exceed the threshold, the send already happened
    expect(decideMessage(set('sent'), 9, 2)).toEqual({ kind: 'finish_delete' });
  });

  it('fully processed message re-delivered → ghost', () => {
    expect(decideMessage(set('sent', 'deleted'), 1, 2)).toEqual({ kind: 'ghost' });
    expect(decideMessage(set('quarantined'), 3, 2)).toEqual({ kind: 'ghost' });
    expect(decideMessage(set('skipped_duplicate'), 1, 2)).toEqual({ kind: 'ghost' });
  });
});

describe('foldCounters — deterministic replay', () => {
  it('folds journal rows into counters', () => {
    const rows = [
      { action: 'sent' },
      { action: 'deleted' },
      { action: 'sent' },
      { action: 'quarantined' },
      { action: 'skipped_duplicate' },
    ] as const;
    expect(foldCounters(rows as unknown as Array<{ action: JournalAction }>)).toEqual({
      redriven: 2,
      quarantined: 1,
      skipped: 1,
    });
  });

  it('same journal always yields same counters (replay-safe)', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      action: (i % 2 === 0 ? 'sent' : 'deleted') as JournalAction,
    }));
    expect(foldCounters(rows)).toEqual(foldCounters([...rows]));
  });
});

describe('TokenBucket', () => {
  it('allows an initial burst up to the rate, then throttles', () => {
    const now = 0;
    const bucket = new TokenBucket(5, () => now);
    for (let i = 0; i < 5; i++) expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });

  it('refills proportionally with time', () => {
    let now = 0;
    const bucket = new TokenBucket(10, () => now);
    for (let i = 0; i < 10; i++) bucket.tryTake();
    expect(bucket.tryTake()).toBe(false);
    now += 500; // half a second → 5 tokens
    for (let i = 0; i < 5; i++) expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });

  it('never exceeds capacity after a long idle', () => {
    let now = 0;
    const bucket = new TokenBucket(3, () => now);
    now += 60_000;
    for (let i = 0; i < 3; i++) expect(bucket.tryTake()).toBe(true);
    expect(bucket.tryTake()).toBe(false);
  });
});

describe('shouldAutoRedrive — reconciler policy evaluation', () => {
  const base = { autoRedrive: true, dlqDepth: 30, dlqAlarmDepth: 25, hasActiveJob: false };

  it('fires when enabled, in alarm, and idle', () => {
    expect(shouldAutoRedrive(base)).toBe(true);
  });
  it('never fires when the policy disables it', () => {
    expect(shouldAutoRedrive({ ...base, autoRedrive: false })).toBe(false);
  });
  it('never fires below the alarm depth', () => {
    expect(shouldAutoRedrive({ ...base, dlqDepth: 24 })).toBe(false);
  });
  it('never stacks jobs', () => {
    expect(shouldAutoRedrive({ ...base, hasActiveJob: true })).toBe(false);
  });
  it('boundary: exactly at alarm depth fires', () => {
    expect(shouldAutoRedrive({ ...base, dlqDepth: 25 })).toBe(true);
  });
});
