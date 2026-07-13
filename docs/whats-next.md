# What I'd build next

Ordered by what I'd actually do first, given the current state.

## 0. Producer-side sequencing (close the completeness gap)
The completeness API is honest about its limit: it only knows about *known* failures
(messages observed in the DLQ). A message lost upstream of the queue is invisible. Next:
producers stamp a per-entity monotonic sequence number in the envelope; the consumer
records it; completeness gains a gap-detection dimension ("events 1-4 and 6 present,
5 missing") that catches losses the DLQ never sees.

## 1. Multi-worker execution (correctness under scale)
Today a single worker instance claims jobs by simple `SELECT`. Next: `SELECT ... FOR
UPDATE SKIP LOCKED` (or Postgres advisory locks keyed by job id) so N workers can run
concurrent jobs across different queues without stepping on each other. The journal
already makes per-message processing idempotent, so this is a claiming problem, not a
correctness rework.

## 2. Selective redrive
Redrive a *subset*: filter by error code (the preview seam already classifies), payload
substring, fingerprint, or age. The journal design doesn't change — a job just gets a
`filter` column and the executor skips non-matching messages (journaled as skipped, so
the run stays explainable).

## 3. Temporal (or equivalent) for the workflow layer
The hand-rolled journal is deliberately small and auditable — and it taught me exactly
what a durable-workflow engine buys. When workflows multiply (redrive + archive +
replay-to-staging + scheduled compaction), porting the executor to Temporal activities
with the same idempotency keys removes the bespoke resume logic.

## 4. GitOps delivery
The kustomize base/overlay split is already ArgoCD-shaped. Next: an `envs/` repo layout,
Application manifests, image-digest pinning via CI, and progressive rollout (worker last,
`Recreate` preserved). CI would push images + bump digests; Argo does the rest.

## 5. Adaptive redrive rate
The reconciler already samples consumer-side depth. Close the loop: if main-queue depth
grows while a redrive runs (consumer still broken / can't keep up), automatically slow or
pause the job; resume when it drains. Turns a static rate into backpressure.

## 6. RBAC + operator identity
Replace the implicit single operator with authenticated identities (OIDC), roles
(viewer / operator / admin), and per-action authorization. The audit log already has an
`actor` column waiting for real names.

## 7. Observability build-out
Grafana dashboard (depths, redrive outcomes, job durations from `http_request_duration_seconds`
and `redrive_messages_total`), alert rules (DLQ alarm, stale heartbeat, failed jobs), and
OpenTelemetry traces through api → worker → SQS.

## 8. Payload preview plugins
`renderPreview()` is one hardcoded seam. Make it a registry keyed by queue (HL7, JSON
schema, protobuf descriptor), configurable from the UI, so one deployment serves teams
with different payloads.

## 9. Agent hardening
The summarizer is deliberately minimal. Next steps: authenticated agent identity (its
own credential, not the open API), a token budget per task (Leash-style spend governor),
selective redrive requests ("prioritize the messages blocking my entity" — an audited,
rate-limited privilege), and entity-table partitioning by tenant prefix once cardinality
demands it.
