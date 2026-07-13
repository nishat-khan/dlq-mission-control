import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** Registered queue pairs + their declarative policy (the desired state). */
export const queues = pgTable('queues', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  mainQueueUrl: text('main_queue_url').notNull(),
  dlqUrl: text('dlq_url').notNull(),
  autoRedrive: boolean('auto_redrive').notNull().default(false),
  redriveRatePerSec: integer('redrive_rate_per_sec').notNull().default(5),
  dlqAlarmDepth: integer('dlq_alarm_depth').notNull().default(25),
  quarantineAfterAttempts: integer('quarantine_after_attempts').notNull().default(2),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Redrive job state machine: pending → running → completed | failed | killed. */
export const redriveJobs = pgTable(
  'redrive_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queueId: uuid('queue_id')
      .notNull()
      .references(() => queues.id),
    state: text('state')
      .$type<'pending' | 'running' | 'completed' | 'failed' | 'killed'>()
      .notNull()
      .default('pending'),
    requestedBy: text('requested_by').$type<'operator' | 'reconciler'>().notNull(),
    ratePerSec: integer('rate_per_sec').notNull(),
    totalEstimate: integer('total_estimate').notNull().default(0),
    redriven: integer('redriven').notNull().default(0),
    quarantined: integer('quarantined').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('idx_jobs_queue').on(t.queueId, t.createdAt)],
);

/**
 * The durability journal — append-only record of every side effect a redrive
 * job performs. The journal is the source of truth; the worker process is a
 * cache. Uniqueness on (job, message, action) makes replay idempotent: a
 * crashed-and-restarted job can never double-redrive a message.
 */
export const redriveEvents = pgTable(
  'redrive_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => redriveJobs.id),
    dlqMessageId: text('dlq_message_id').notNull(),
    fingerprint: text('fingerprint').notNull(),
    action: text('action')
      .$type<'sent' | 'deleted' | 'quarantined' | 'skipped_duplicate'>()
      .notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_journal_step').on(t.jobId, t.dlqMessageId, t.action),
    index('idx_journal_job').on(t.jobId),
  ],
);

/** Poison tracking: how many redrives has this exact payload been through? */
export const messageAttempts = pgTable('message_attempts', {
  fingerprint: text('fingerprint').primaryKey(),
  queueId: uuid('queue_id')
    .notNull()
    .references(() => queues.id),
  redriveAttempts: integer('redrive_attempts').notNull().default(0),
  firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
});

export const quarantine = pgTable(
  'quarantine',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    queueId: uuid('queue_id')
      .notNull()
      .references(() => queues.id),
    fingerprint: text('fingerprint').notNull(),
    body: text('body').notNull(),
    reason: text('reason').notNull(),
    attempts: integer('attempts').notNull(),
    jobId: uuid('job_id').references(() => redriveJobs.id),
    status: text('status').$type<'held' | 'discarded' | 'released'>().notNull().default('held'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_quarantine_queue').on(t.queueId, t.status)],
);

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  actor: text('actor').$type<'operator' | 'reconciler' | 'system' | 'agent'>().notNull(),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>(),
  ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
});

export const queueDepthSamples = pgTable(
  'queue_depth_samples',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    queueId: uuid('queue_id')
      .notNull()
      .references(() => queues.id),
    mainDepth: integer('main_depth').notNull(),
    dlqDepth: integer('dlq_depth').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_samples_queue_ts').on(t.queueId, t.ts)],
);

/** Component heartbeats (worker main loop, reconciler) for the ops panel. */
export const runtimeStatus = pgTable('runtime_status', {
  component: text('component').primaryKey(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
  details: jsonb('details').$type<Record<string, unknown>>(),
});

/**
 * Entity-level completeness: which messages are BLOCKING which entity right
 * now. Kept as its own table (not bolted onto message_attempts) because its
 * cardinality scales with entities × failures; entity_key is 'tenant:mrn', so
 * tenant is a natural partition prefix when this grows.
 *
 * State machine: blocking → pending (redriven, outcome unknown) → cleared
 *                blocking/pending → abandoned (quarantined or discarded)
 */
export const entityMessages = pgTable(
  'entity_messages',
  {
    queueId: uuid('queue_id')
      .notNull()
      .references(() => queues.id),
    fingerprint: text('fingerprint').notNull(),
    entityKey: text('entity_key').notNull(),
    state: text('state')
      .$type<'blocking' | 'pending' | 'cleared' | 'abandoned'>()
      .notNull()
      .default('blocking'),
    errorCode: text('error_code'),
    firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_entity_msg').on(t.queueId, t.fingerprint),
    index('idx_entity_msg_key').on(t.entityKey, t.state),
  ],
);

/**
 * Downstream agent tasks. A task is blocked while its entity has
 * blocking/pending messages; abandoned messages become disclosed gaps.
 * pending → blocked → summarizing → complete | complete_with_gaps | failed
 */
export const summaryTasks = pgTable(
  'summary_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entityKey: text('entity_key').notNull(),
    state: text('state')
      .$type<'pending' | 'blocked' | 'summarizing' | 'complete' | 'complete_with_gaps' | 'failed'>()
      .notNull()
      .default('pending'),
    blockedOn: jsonb('blocked_on').$type<Array<Record<string, unknown>>>(),
    gaps: jsonb('gaps').$type<Array<Record<string, unknown>>>(),
    summary: text('summary'),
    generator: text('generator'), // 'template' | model id
    error: text('error'),
    requestedBy: text('requested_by').notNull().default('operator'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_summary_tasks_state').on(t.state, t.createdAt)],
);
