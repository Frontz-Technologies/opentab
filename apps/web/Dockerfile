# syntax=docker/dockerfile:1.7
# Keep the PostgreSQL 16 client available and match the production server.
FROM node:26-alpine3.23 AS base
RUN apk add --no-cache postgresql16-client age curl
WORKDIR /app
# Node 26 images no longer ship corepack; install the pinned pnpm directly.
RUN npm install -g pnpm@10.33.0

# --- Deps stage ---
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY patches patches
COPY apps/web/package.json apps/web/
COPY packages packages
RUN pnpm install --frozen-lockfile

# Dedicated backup and recovery tools; the normal web image does not need them.
FROM deps AS backup-runner
RUN apk add --no-cache restic rclone
COPY apps/web/lib apps/web/lib
# The worker renders invoice PDFs (accountant packages) from these templates.
COPY apps/web/components/invoicing apps/web/components/invoicing
# ...and the translated texts for the MISSING.txt file in the ZIP.
COPY apps/web/messages apps/web/messages
COPY apps/web/scripts apps/web/scripts
COPY apps/web/worker.ts apps/web/tsconfig.json apps/web/
WORKDIR /app/apps/web
ENV NODE_ENV=production
# Eight threads for name lookups (libuv uses half of them); see lib/net-safety.
ENV UV_THREADPOOL_SIZE=16
CMD ["node", "--conditions=react-server", "--import", "tsx", "./worker.ts"]

# --- Builder stage ---
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=deps /app/packages ./packages
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @opentab/web build

# --- Runner stage ---
FROM base AS runner
ENV NODE_ENV=production
# Eight threads for name lookups (libuv uses half of them); see lib/net-safety.
ENV UV_THREADPOOL_SIZE=16
ENV NEXT_TELEMETRY_DISABLED=1

# Web entrypoint
COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json
# `next start` reads the config again at start: body limits and other runtime
# settings come from it, so the server would run on Next's defaults without it.
COPY --from=builder /app/apps/web/next.config.ts ./apps/web/next.config.ts
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/web/scripts ./apps/web/scripts
COPY --from=builder /app/apps/web/worker.ts ./apps/web/worker.ts
COPY --from=builder /app/apps/web/lib ./apps/web/lib
COPY --from=builder /app/apps/web/components/invoicing ./apps/web/components/invoicing
COPY --from=builder /app/apps/web/messages ./apps/web/messages
COPY --from=builder /app/apps/web/instrumentation.ts ./apps/web/instrumentation.ts
# tsx resolves the `@/*` path alias via tsconfig.json at runtime — the
# worker (run via `tsx ./worker.ts`) imports `@/lib/...` and breaks
# without it.
COPY --from=builder /app/apps/web/tsconfig.json ./apps/web/tsconfig.json

WORKDIR /app/apps/web
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD curl --fail http://localhost:3000/api/healthz || exit 1
CMD ["node", "node_modules/next/dist/bin/next", "start"]
