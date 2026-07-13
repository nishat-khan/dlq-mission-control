# DLQ Mission Control

A mini **control plane for SQS dead-letter queue health**: declarative per-queue policies, a
reconciliation loop that watches real queue depths, **durable, crash-resumable redrive
jobs**, and **entity-level completeness tracking** that tells downstream consumers — including
an AI summarizer agent — exactly which dead letters are blocking their work. Wrapped in an
operator UI that makes every step of the workflow visible.

![CI](https://github.com/nishat-khan/dlq-mission-control/actions/workflows/ci.yml/badge.svg)

```bash
make up        # docker compose: LocalStack SQS + Postgres + api + worker + demo + web
open http://localhost:3000
```

## The problem

Every team running SQS eventually accumulates dead letters. Triage is usually a pile of
ad-hoc scripts, and AWS's native redrive is coarse: all-or-nothing, no rate control, no
resumability, no memory of which payloads keep failing, and no audit trail of who redrove
what. When the consumer bug is fixed at 2am, someone still has to babysit the redrive —
and if their laptop dies halfway through, they can't tell what was already re-sent.

DLQ Mission Control treats queue health as a **control-plane problem**:

- **Declarative policy** per queue: auto-redrive on/off, redrive rate, DLQ alarm depth,
  quarantine threshold. The operator states intent; the system converges.
- **Reconciliation loop**: every 5s the worker observes *actual* state (real SQS depths)
  and compares it to *desired* state (the policy). DLQ over the alarm depth with
  auto-redrive on → it starts a redrive job itself, audited as `reconciler`.
- **Durable redrive jobs**: every side effect is journaled in Postgres. Kill the worker
  mid-job (`make kill-worker`), restart it (`make revive-worker`) — the job resumes
  exactly where it died and **never double-redrives a message**. A killed job stays
  killed across restarts.
- **Poison detection**: payloads that keep coming back are fingerprinted, counted, and
  quarantined after N redrives so the rest of the queue can drain. Quarantined messages
  can be inspected, discarded, or given one more chance from the UI.
- **Entity-level completeness**: a dead letter isn't just a queue-depth statistic — it
  blocks *someone downstream*. The platform indexes dead letters by the entity key in
  their envelope (`tenant:MRN`) and answers "is anything this entity sent still dead or
  in limbo?" via a completeness API. Terminal actions propagate: **discarding a
  quarantined message tells every downstream waiter to stop waiting** — no deadlocks.
- **A downstream AI agent, governed**: a summarizer agent consumes patient event
  histories, but only through the same audited REST API operators use (`actor: 'agent'`
  in the audit log). It *blocks* on incomplete entities, shows exactly which fingerprints
  it waits on, and renders abandoned messages as **disclosed gaps** in its summaries —
  never silent omissions. Correctness over confidence.
- **Everything audited**: operator, reconciler, and agent actions land in the same audit
  log, attributed.

The platform is **payload-agnostic** — it fingerprints opaque bytes. The demo workload is
an HL7-lite hospital ADT feed (admits/discharges/transfers) with a deliberately strict
consumer, because that's exactly the kind of integration whose DLQs page people at 2am.
Payload rendering is one swappable seam (`apps/api/src/preview.ts`).

## Architecture

```
┌─ web (Next.js, :3000) ── REST + SSE ──┐          summarizer agent (Claude or template)
│  queues · inspector · redrive ·       ▼          │ tasks + completeness + heartbeat
│  quarantine · agent · ops    api (Fastify, :4000) ◀── via the public API (audited)
│                              /api/v1 · OpenAPI /docs · /metrics
│                                  │ Postgres (state + journal + LISTEN/NOTIFY)
│                                  ▼
│  worker ── reconciler loop (depths vs policy → jobs; DLQ entity scan)
│         └─ redrive executor (journaled · rate-limited · resumable · kill switch)
│                                  │ AWS SDK v3
│                                  ▼
└─────────────── LocalStack SQS: hl7-ingest.fifo ⇄ hl7-ingest-dlq.fifo
                       ▲                  ▲ (real RedrivePolicy, maxReceiveCount=3,
                 demo producer            │  MessageGroupId = tenant:MRN)
                 (~20% malformed,   demo consumer (strict HL7 parser; rejects →
                  patient sessions)  dead-letters; valid → de-identified event store)
```

Nothing simulates dead-lettering: the demo consumer simply doesn't ack invalid messages,
and **real SQS redelivery + RedrivePolicy** moves them to the DLQ. The queues are FIFO
with `MessageGroupId = tenant:MRN` for per-patient ordering — which also demos FIFO
head-of-line blocking: one poison message stalls its whole patient group until it
dead-letters. Correlation travels in the **envelope** (an `entityKey` message attribute),
never by parsing bodies — even unparseable dead letters stay attributable.

### The durability mechanic (the core of the project)

The journal (`redrive_events`) is append-only with a unique `(job_id, dlq_message_id,
action)` index. Redriving one message is a two-phase step:

```
receive → [journal has 'sent'?] ─yes→ delete from DLQ only   (crash was between send+delete)
             │no
             ├─ attempts ≥ threshold → quarantine + delete    (poison)
             └─ send to main queue → journal 'sent' → delete → journal 'deleted'
```

A crash at *any* point leaves the message either untouched (visibility timeout returns it)
or journaled as `sent` (resume path deletes without re-sending). On worker boot, `running`
jobs are picked up first and their counters are rebuilt by folding the journal —
**the journal is the source of truth; the worker process is a cache.** At-least-once
transport becomes effectively-once redrive.

State machines:

```
RedriveJob:   pending → running → completed | failed | killed
                         ↑ (crash: resumes running from journal)
Message:      dead → redriving → redriven | quarantined
                      (re-arrival: dead again, attempts+1 → eventually quarantined)
EntityMsg:    blocking → pending → cleared          (redriven and processed)
              blocking | pending → abandoned         (quarantined or discarded)
SummaryTask:  pending → blocked ⇄ … → summarizing → complete | complete_with_gaps | failed
                        (blocked while its entity has blocking/pending messages;
                         abandoned messages surface as disclosed gaps)
```

### Entity completeness (the dependency made visible)

The reconciler runs a non-consuming DLQ scan that indexes dead letters by envelope
`entityKey`. `GET /entities/:key/completeness` answers with a **precise guarantee**:
"nothing this entity sent is currently dead-lettered or in redrive limbo." That is a
statement about *known* failures only — a message lost upstream of the queue is invisible
here (detecting that requires producer-side sequence numbers; see whats-next).

Terminal-state propagation is the part that prevents deadlocks: quarantining or
discarding a message flips its entity record to `abandoned`, and every waiting task
stops waiting and discloses the gap instead. Order-sensitivity is handled in two layers:
FIFO groups give the consumer in-order processing per patient, and the summarizer reads
the event store sorted by **event time**, so a redriven message that arrives hours late
still lands in its correct place in the history.

### HIPAA posture: data minimization by construction

The consumer's event store keeps only `entity_key, event_type, event_ts` — no names, no
DOB. The AI agent cannot leak PHI to the LLM because the store never kept it; that is a
stronger guarantee than prompt-time redaction. Payloads (which do contain synthetic
names) live only in the quarantine table, which in a real deployment would be encrypted
at rest and access-audited.

## Run it

Prereqs: Docker. (For k8s: kind + kubectl. For dev: Node 22+, pnpm.)

```bash
make up          # full stack on compose — UI :3000, API :4000 (+ /docs), worker ops :4001
make logs        # follow logs
make down        # tear down

# the durability demo
make kill-worker    # SIGKILL the worker while a redrive is running
make revive-worker  # bring it back — watch the job resume in the UI

# quality gates
make test        # unit tests (journal decision table, token bucket, policy, HL7 parser)
make e2e         # full crash-resume e2e against a fresh compose stack (what CI runs)

# kubernetes (local, kind)
make k8s-up      # create cluster, build+load images, kubectl apply -k, wait for Ready
make k8s-status
make k8s-down
```

Suggested first demo: open the UI → watch DLQ depth climb (the alarm badge trips at 25) →
enable auto-redrive in the policy editor, or hit **Start redrive** → watch live progress →
`make kill-worker` at ~40% → `make revive-worker` → job completes; the Quarantine tab
fills with poison messages that would otherwise have looped forever.

Second act — the agent: open **Agent** → pick a patient with blocking messages →
**Summarize** → the task blocks, showing the exact fingerprints it waits on → resolve
them (redrive until quarantined, or discard from Quarantine) → the task completes with a
**disclosure** naming every gap. To enable real LLM summaries instead of the template:
`ANTHROPIC_API_KEY=sk-... make up` (the key reaches only the summarizer container).

## API

`/api/v1` (OpenAPI at `/docs`): queues + policy CRUD, DLQ peek with payload previews,
redrive job lifecycle (start / watch / kill), quarantine actions, audit log, component
status, and an SSE stream (`/events`) that pushes job progress, depth samples, and
quarantine changes to the UI. Consistent error envelope; zod-validated bodies; the same
zod schemas are imported by the web app (`packages/shared`).

## Testing

- **Unit** (`vitest`): the executor's pure decision table (`decideMessage` — including the
  crashed-between-send-and-delete case), deterministic journal folds, token-bucket rate
  limiter with injected clock, reconciler policy evaluation, HL7 parser corruption →
  error-code mapping.
- **E2E** (`scripts/e2e.ts`, runs in CI): brings up the full compose stack, waits for real
  dead letters, starts a redrive, `docker kill`s the worker mid-job, restarts it, then
  asserts the job completes with **zero duplicate sends** (SQL over the journal) and the
  DLQ drained.

## Design decisions & trade-offs

- **Journal in Postgres, not SQS attributes** — the control plane needs its own durable
  memory: attempt counts survive message re-arrival (new MessageId), and the journal
  doubles as the audit/progress source. `LISTEN/NOTIFY` gives the UI live updates without
  adding a broker.
- **Worker as a separate process** from the API — crash-resume is demoable (and testable)
  by killing one container while the control plane stays up. `Recreate` strategy in k8s so
  a rollout never runs two executors.
- **Peek uses short-visibility receives** — SQS has no true peek; messages being inspected
  are hidden for ~1s. Accepted and documented rather than worked around.
- **`skipped_duplicate` journal rows** — even no-op decisions are recorded, so a resumed
  job's history is complete and explainable in the UI.
- **tsx at runtime instead of an AOT build** for backend services — this is a local-first
  project; sub-second container startup matters more than build-time type stripping. The
  Next.js app does get a production build.
- **Fingerprint = sha256(body)** — poison tracking survives re-sends (which change the
  MessageId). Two different failures with identical bodies are the same poison, which is
  the desired semantic.

## Non-Goals

- **No LLM in the control plane** — the reconciler, executor, and journal are fully
  deterministic. The AI agent is a *consumer* of the platform (audited, completeness-
  gated), never a decision-maker inside it. It also runs key-optional: without an
  `ANTHROPIC_API_KEY` a deterministic template produces the same states and disclosures.
- **No auth / multi-tenancy** — single-operator tool; RBAC is a whats-next item.
  (Tenancy is foreshadowed: entity keys are `tenant:MRN`, a natural partition prefix.)
- **No real AWS** — LocalStack only, real AWS SDK calls. Pointing at real SQS is an
  endpoint change, deliberately unexercised here.
- **No generic workflow DSL** — one workflow (redrive) done properly beats a half-built
  engine. Temporal is named in whats-next for when workflows multiply.
- **Single worker instance** — cross-process job claiming needs advisory locks; out of
  scope, called out in `worker.yaml` and whats-next.
- **No Grafana/alerting stack** — `/metrics` exposes Prometheus format; the in-UI ops
  panel covers the demo. Wiring a dashboard is deployment work, not product work.
- **DLQ peek is approximate** — inherent to SQS semantics, documented above.

## Repo layout

```
apps/web        Next.js operator UI          apps/api        Fastify control-plane API
apps/worker     reconciler + redrive executor apps/demo      HL7 producer + strict consumer
apps/summarizer downstream AI agent           packages/hl7   HL7-lite generator/parser
packages/shared zod API contracts             deploy/k8s     kustomize base + kind overlay
deploy/compose  local stack                   docs/          architecture, whats-next
scripts/e2e.ts  crash-resume e2e              ai-log/        AI collaboration transcript
```

## What I'd build next

See [docs/whats-next.md](docs/whats-next.md).
