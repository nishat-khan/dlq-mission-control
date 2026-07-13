# syntax=docker/dockerfile:1
# Single multi-stage Dockerfile with one target per app.

FROM node:24-alpine AS deps
RUN npm install -g pnpm@11
WORKDIR /repo
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/demo/package.json apps/demo/
COPY apps/web/package.json apps/web/
COPY apps/summarizer/package.json apps/summarizer/
COPY packages/shared/package.json packages/shared/
COPY packages/hl7/package.json packages/hl7/
RUN pnpm install --frozen-lockfile
COPY . .

# ---- backend services run TypeScript directly via tsx (local-first project;
# ---- an AOT build step is a deliberate non-goal, documented in the README)
FROM deps AS api
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@dlq/api", "start"]

FROM deps AS worker
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@dlq/worker", "start"]

FROM deps AS demo
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@dlq/demo", "producer"]

FROM deps AS summarizer
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@dlq/summarizer", "start"]

# ---- web is built ahead of time (Next.js production build)
FROM deps AS web
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN pnpm --filter @dlq/web build
ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@dlq/web", "start"]
