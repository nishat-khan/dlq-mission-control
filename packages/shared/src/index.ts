import { z } from 'zod';

// ---------------------------------------------------------------------------
// Declarative queue policy — the desired state the reconciler converges toward.
// ---------------------------------------------------------------------------

export const QueuePolicySchema = z.object({
  /** Reconciler may start redrive jobs on its own when the alarm depth trips. */
  autoRedrive: z.boolean(),
  /** Token-bucket rate for redrive jobs, messages/second. */
  redriveRatePerSec: z.number().int().min(1).max(100),
  /** DLQ depth at which the queue is considered in alarm. */
  dlqAlarmDepth: z.number().int().min(1),
  /** Nth time the platform sees the same payload in a redrive → quarantine. */
  quarantineAfterAttempts: z.number().int().min(1).max(10),
});
export type QueuePolicy = z.infer<typeof QueuePolicySchema>;

export const DEFAULT_POLICY: QueuePolicy = {
  autoRedrive: false,
  redriveRatePerSec: 5,
  dlqAlarmDepth: 25,
  quarantineAfterAttempts: 2,
};

export const QueueSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  mainQueueUrl: z.string(),
  dlqUrl: z.string(),
  policy: QueuePolicySchema,
  createdAt: z.string(),
});
export type Queue = z.infer<typeof QueueSchema>;

export const DepthSampleSchema = z.object({
  queueId: z.string().uuid(),
  mainDepth: z.number().int(),
  dlqDepth: z.number().int(),
  ts: z.string(),
});
export type DepthSample = z.infer<typeof DepthSampleSchema>;

export const QueueWithDepthSchema = QueueSchema.extend({
  mainDepth: z.number().int().nullable(),
  dlqDepth: z.number().int().nullable(),
  inAlarm: z.boolean(),
  recentSamples: z.array(DepthSampleSchema),
});
export type QueueWithDepth = z.infer<typeof QueueWithDepthSchema>;

export const RegisterQueueSchema = z.object({
  /** Main queue name; DLQ resolved as `<name>-dlq` unless given explicitly. */
  name: z.string().min(1),
  dlqName: z.string().min(1).optional(),
  policy: QueuePolicySchema.partial().optional(),
});
export type RegisterQueue = z.infer<typeof RegisterQueueSchema>;

// ---------------------------------------------------------------------------
// Redrive jobs — durable workflow state machine:
//   pending → running → completed | failed | killed
// (worker crash while running ⇒ the job resumes from its journal on restart)
// ---------------------------------------------------------------------------

export const JobStateSchema = z.enum(['pending', 'running', 'completed', 'failed', 'killed']);
export type JobState = z.infer<typeof JobStateSchema>;

export const RedriveJobSchema = z.object({
  id: z.string().uuid(),
  queueId: z.string().uuid(),
  queueName: z.string().optional(),
  state: JobStateSchema,
  requestedBy: z.enum(['operator', 'reconciler']),
  ratePerSec: z.number().int(),
  totalEstimate: z.number().int(),
  redriven: z.number().int(),
  quarantined: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  error: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type RedriveJob = z.infer<typeof RedriveJobSchema>;

export const StartRedriveSchema = z.object({
  ratePerSec: z.number().int().min(1).max(100).optional(),
});
export type StartRedrive = z.infer<typeof StartRedriveSchema>;

// ---------------------------------------------------------------------------
// DLQ peek + payload preview (the preview renderer is the single
// workload-aware seam in the platform; everything else treats bodies as bytes)
// ---------------------------------------------------------------------------

export const PayloadPreviewSchema = z.object({
  ok: z.boolean(),
  title: z.string(),
  detail: z.string().optional(),
  errorCode: z.string().optional(),
});
export type PayloadPreview = z.infer<typeof PayloadPreviewSchema>;

export const PeekedMessageSchema = z.object({
  messageId: z.string(),
  body: z.string(),
  fingerprint: z.string(),
  receiveCount: z.number().int().nullable(),
  sentAt: z.string().nullable(),
  attempts: z.number().int(),
  preview: PayloadPreviewSchema,
});
export type PeekedMessage = z.infer<typeof PeekedMessageSchema>;

// ---------------------------------------------------------------------------
// Quarantine
// ---------------------------------------------------------------------------

export const QuarantineStatusSchema = z.enum(['held', 'discarded', 'released']);

export const QuarantineItemSchema = z.object({
  id: z.string().uuid(),
  queueId: z.string().uuid(),
  fingerprint: z.string(),
  body: z.string(),
  reason: z.string(),
  attempts: z.number().int(),
  jobId: z.string().uuid().nullable(),
  status: QuarantineStatusSchema,
  createdAt: z.string(),
  preview: PayloadPreviewSchema.optional(),
});
export type QuarantineItem = z.infer<typeof QuarantineItemSchema>;

// ---------------------------------------------------------------------------
// Audit + runtime status
// ---------------------------------------------------------------------------

export const AuditEntrySchema = z.object({
  id: z.number().int(),
  actor: z.enum(['operator', 'reconciler', 'system', 'agent']),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  details: z.record(z.unknown()).nullable(),
  ts: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const RuntimeStatusSchema = z.object({
  component: z.string(),
  lastSeen: z.string(),
  details: z.record(z.unknown()).nullable(),
});
export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;

// ---------------------------------------------------------------------------
// SSE events (worker NOTIFYs postgres; API bridges to the browser)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Entity-level completeness + downstream agent tasks
// ---------------------------------------------------------------------------

export const EntityMessageStateSchema = z.enum(['blocking', 'pending', 'cleared', 'abandoned']);
export type EntityMessageState = z.infer<typeof EntityMessageStateSchema>;

export const EntityMessageSchema = z.object({
  queueId: z.string().uuid(),
  fingerprint: z.string(),
  entityKey: z.string(),
  state: EntityMessageStateSchema,
  errorCode: z.string().nullable(),
  firstSeen: z.string(),
  lastSeen: z.string(),
});
export type EntityMessage = z.infer<typeof EntityMessageSchema>;

/**
 * Completeness is a statement about KNOWN failures only: "nothing this entity
 * sent is currently dead or in limbo." Messages lost before the queue are
 * invisible here — that guarantee needs producer-side sequencing.
 */
export const EntityCompletenessSchema = z.object({
  entityKey: z.string(),
  complete: z.boolean(), // no blocking or pending messages
  blocking: z.array(EntityMessageSchema),
  pending: z.array(EntityMessageSchema),
  abandoned: z.array(EntityMessageSchema), // known gaps: disclose, don't wait
});
export type EntityCompleteness = z.infer<typeof EntityCompletenessSchema>;

export const AgentEntitySchema = z.object({
  entityKey: z.string(),
  eventCount: z.number().int(),
  lastEventTs: z.string().nullable(),
  blockingCount: z.number().int(),
  abandonedCount: z.number().int(),
});
export type AgentEntity = z.infer<typeof AgentEntitySchema>;

export const SummaryTaskStateSchema = z.enum([
  'pending',
  'blocked',
  'summarizing',
  'complete',
  'complete_with_gaps',
  'failed',
]);
export type SummaryTaskState = z.infer<typeof SummaryTaskStateSchema>;

export const SummaryTaskSchema = z.object({
  id: z.string().uuid(),
  entityKey: z.string(),
  state: SummaryTaskStateSchema,
  blockedOn: z.array(z.record(z.unknown())).nullable(),
  gaps: z.array(z.record(z.unknown())).nullable(),
  summary: z.string().nullable(),
  generator: z.string().nullable(),
  error: z.string().nullable(),
  requestedBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SummaryTask = z.infer<typeof SummaryTaskSchema>;

export const PatchSummaryTaskSchema = z.object({
  state: SummaryTaskStateSchema.optional(),
  blockedOn: z.array(z.record(z.unknown())).nullable().optional(),
  gaps: z.array(z.record(z.unknown())).nullable().optional(),
  summary: z.string().optional(),
  generator: z.string().optional(),
  error: z.string().optional(),
});
export type PatchSummaryTask = z.infer<typeof PatchSummaryTaskSchema>;

// ---------------------------------------------------------------------------
// SSE events (worker NOTIFYs postgres; API bridges to the browser)
// ---------------------------------------------------------------------------

export const SseEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello') }),
  z.object({ type: z.literal('job'), job: RedriveJobSchema }),
  z.object({ type: z.literal('depth'), sample: DepthSampleSchema }),
  z.object({ type: z.literal('quarantine'), queueId: z.string() }),
  z.object({ type: z.literal('task'), task: SummaryTaskSchema }),
]);
export type SseEvent = z.infer<typeof SseEventSchema>;

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    message: z.string(),
    statusCode: z.number().int(),
    code: z.string().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;
