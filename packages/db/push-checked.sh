#!/bin/sh
set -eu

# The pinned CLI can print a PostgreSQL error and still exit successfully.
# Require its final success message as well as a successful exit.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if ! NO_COLOR=1 pnpm db:push >"$log" 2>&1; then
  cat "$log" >&2
  exit 1
fi
cat "$log"
tail -n 1 "$log" | grep -Eq '^\[(✓|i)\] (Changes applied|No changes detected)$'
