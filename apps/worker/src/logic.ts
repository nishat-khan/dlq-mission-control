/**
 * Pure decision logic for the redrive executor — no I/O, fully unit-testable.
 * The journal is the source of truth; the worker process is a cache.
 */

export type JournalAction = 'sent' | 'deleted' | 'quarantined' | 'skipped_duplicate';

export type MessageDecision =
  | { kind: 'ghost' } // fully processed in a previous life; delete + mark duplicate
  | { kind: 'finish_delete' } // sent but not deleted before a crash; just delete
  | { kind: 'quarantine' } // poison: attempts reached the policy threshold
  | { kind: 'resend' }; // normal path: send to main queue, then delete

/**
 * Decide what to do with a DLQ message given its journal history for this job
 * and how many redrive attempts this payload has been through overall.
 *
 * `attempts` must ALREADY include the current attempt (increment-then-decide).
 */
export function decideMessage(
  priorActions: ReadonlySet<JournalAction>,
  attempts: number,
  quarantineAfterAttempts: number,
): MessageDecision {
  if (
    priorActions.has('deleted') ||
    priorActions.has('quarantined') ||
    priorActions.has('skipped_duplicate')
  ) {
    return { kind: 'ghost' };
  }
  if (priorActions.has('sent')) {
    // Crash happened between SendMessage and DeleteMessage: the redrive already
    // took effect, so deleting is the only remaining side effect. Never resend.
    return { kind: 'finish_delete' };
  }
  if (attempts >= quarantineAfterAttempts) {
    return { kind: 'quarantine' };
  }
  return { kind: 'resend' };
}

export interface JobCounters {
  redriven: number;
  quarantined: number;
  skipped: number;
}

/** Deterministic replay: fold journal rows into job counters. */
export function foldCounters(rows: ReadonlyArray<{ action: JournalAction }>): JobCounters {
  const counters: JobCounters = { redriven: 0, quarantined: 0, skipped: 0 };
  for (const row of rows) {
    if (row.action === 'sent') counters.redriven++;
    else if (row.action === 'quarantined') counters.quarantined++;
    else if (row.action === 'skipped_duplicate') counters.skipped++;
  }
  return counters;
}

/** Token bucket rate limiter with an injectable clock (unit-testable). */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly ratePerSec: number,
    private readonly now: () => number = Date.now,
  ) {
    this.tokens = ratePerSec;
    this.last = now();
  }

  private refill(): void {
    const n = this.now();
    this.tokens = Math.min(this.ratePerSec, this.tokens + ((n - this.last) / 1000) * this.ratePerSec);
    this.last = n;
  }

  /** Take a token if available without waiting. */
  tryTake(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  /** Wait until a token is available, then take it. */
  async take(): Promise<void> {
    while (!this.tryTake()) {
      const deficit = (1 - this.tokens) / this.ratePerSec;
      await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(10, deficit * 1000))));
    }
  }
}

/** Reconciler decision: should a new auto-redrive job be started? */
export function shouldAutoRedrive(input: {
  autoRedrive: boolean;
  dlqDepth: number;
  dlqAlarmDepth: number;
  hasActiveJob: boolean;
}): boolean {
  return input.autoRedrive && !input.hasActiveJob && input.dlqDepth >= input.dlqAlarmDepth;
}
