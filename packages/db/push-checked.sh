#!/bin/sh
set -eu

# The pinned CLI can print a PostgreSQL error and still exit successfully.
# Require its final success message as well as a successful exit. Output is
# streamed so a data-loss prompt is visible in the logs while it waits.
log=$(mktemp)
status=$(mktemp)
trap 'rm -f "$log" "$status"' EXIT
{ NO_COLOR=1 pnpm db:push 2>&1 || echo failed >"$status"; } | tee "$log"
[ ! -s "$status" ]
tail -n 1 "$log" | grep -Eq '^\[(✓|i)\] (Changes applied|No changes detected)$'
