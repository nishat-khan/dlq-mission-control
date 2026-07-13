# Architecture

## System shape

Four processes, one database, one queue backend:

| Component | Tech | Responsibility |
|---|---|---|
| `web` | Next.js (App Router) | Operator UI. Consumes the REST API + SSE stream only — no direct DB/SQS access. |
| `api` | Fastify + zod + Drizzle | Control-plane API: queue registry, policy, jobs, quarantine, audit, SSE bridge, OpenAPI. Runs migrations on boot. |
| `worker` | Node (no framework) | Reconciler loop + redrive executor. Owns all queue mutations. |
| `demo` | Node | Workload under management: HL7 producer (patient sessions, FIFO groups) + strict consumer that writes a de-identified event store. |
| `summarizer` | Node (+ Claude, key-optional) | Downstream AI agent. Governed API consumer: blocks on entity completeness, discloses gaps. Reads only the de-identified event store. |

Postgres holds control-plane state and the durability journal. LocalStack provides real
SQS semantics (RedrivePolicy, visibility timeouts, redelivery) via AWS SDK v3.

## Data model

```
queues ──────────────┐ policy lives here (desired state)
  │                  │
  ├─ redrive_jobs ───┤ job state machine + counters (observed progress)
  │    └─ redrive_events   append-only journal, UNIQUE(job, message, action)
  ├─ message_attempts      fingerprint → redrive count (poison memory)
  ├─ quarantine            poison payload store (held / discarded / released)
  ├─ queue_depth_samples   depth time series (2h retention, pruned by reconciler)
  └─ audit_log             every operator/reconciler/agent action
runtime_status             component heartbeats
entity_messages            per-entity blocking state (blocking→pending→cleared|abandoned)
summary_tasks              downstream agent tasks (blocked ⇄ … → complete[_with_gaps])
patient_events             WORKLOAD-owned de-identified event store (not control plane)
```

## Control flow

**Reconciliation (every 5s):** read policies → sample real SQS depths → persist sample +
NOTIFY → if `autoRedrive && dlqDepth >= alarm && no active job` → insert a redrive job
(same table the operator path uses), audited as `reconciler`.

**Redrive execution:** claim `running`-first (resume before new work) → rebuild counters
by folding the journal → loop: check kill switch → receive batch (visibility 60s) → per
message: token-bucket wait → decide from journal history + attempt count → execute the
two-phase step → journal. Completion requires 3 consecutive empty receives *and* zero
visible + in-flight — receives are eventually consistent, one empty poll proves nothing.

**Live updates:** worker `pg_notify('dlq_events', …)` → API holds one LISTEN connection →
fan-out to SSE clients → React pages fold events into local state. No polling in the hot
path (the ops page polls slow-changing status at 10s as a fallback).

## Failure handling by layer

| Failure | Behavior |
|---|---|
| Worker SIGKILL mid-job | Job resumes on restart from journal; no duplicate sends (e2e-tested). |
| Crash between send and delete | Message reappears after visibility timeout; journal shows `sent` → resume path deletes only. |
| Poison message (keeps re-dead-lettering) | Fingerprint attempt count trips policy threshold → quarantined, DLQ drains. |
| API restart | Stateless besides the LISTEN connection; SSE clients reconnect (EventSource auto-retry). |
| Postgres briefly down | API `/readyz` fails (k8s stops routing); worker retries; SSE listener reconnects. |
| LocalStack slow boot | API bootstrap + demo apps retry with backoff; compose healthchecks gate startup order. |
| Operator kills a job | `state='killed'` in Postgres — honored mid-batch and across worker restarts. |
| Operator discards a quarantined message | Entity record flips to `abandoned`; every downstream task blocked on it stops waiting and discloses the gap — no deadlock. |
| Redriven message arrives out of order | FIFO groups order the consumer; the event store is read by event-time, so late arrivals slot into place. |
| Agent's LLM call fails / no API key | Deterministic template summarizer produces the same states and disclosures. |

## API conventions

`/api/v1`, zod-validated bodies, consistent envelope `{ error: { message, statusCode } }`,
pagination via `limit`, OpenAPI generated from the same zod schemas the UI imports
(`packages/shared`) — one source of truth for contracts.

## Security posture (local tool)

No auth by design (see Non-Goals). Secrets are compose/k8s-level dummies for LocalStack.
The quarantine store holds full payload bodies — in a real deployment that table would be
encrypted at rest and access-audited; HL7 payloads here are synthetic.
