#!/usr/bin/env bash
# Runs the real-PostgreSQL race checks for the documents ingest lock.
#
# Usage: scripts/documents-race.sh postgres://user:pass@localhost:5432/opentab_race
#
# Use a throwaway database: it applies the migrations (pnpm db:migrate) and the
# checks create and delete their own organisations. Needs `pnpm install` done.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "Usage: $0 <postgres connection url>" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
export DATABASE_URL="$1"
export TENANCY_PG=1
export DOCUMENTS_RACE=1

pnpm db:migrate
pnpm --filter @opentab/web exec vitest run --maxWorkers=1 __tests__/documents-race.pg.test.ts __tests__/jobs/outbox-race.test.ts
