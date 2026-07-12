# DLQ Mission Control

A mini control plane for SQS dead-letter queue health: **declarative per-queue policies**, a
**reconciliation loop** that watches real DLQ depths, and **durable, crash-resumable redrive
jobs** — with an operator UI that shows exactly what the system is doing.

> Status: under construction. Full README (rationale, architecture, state machines,
> trade-offs, non-goals) lands with the final commit.

## Quick start

```bash
make up        # docker compose: LocalStack SQS + Postgres + api + worker + demo + web
open http://localhost:3000
```

## Layout

```
apps/web        Next.js operator UI
apps/api        Fastify REST + SSE control-plane API
apps/worker     reconciler loop + journaled redrive executor
apps/demo       HL7-lite demo workload (producer + deliberately picky consumer)
packages/shared zod schemas / API contracts
packages/hl7    synthetic HL7 v2-ish generator + strict parser
deploy/compose  local stack (LocalStack, Postgres, services)
deploy/k8s      kustomize manifests for a local kind cluster
```
