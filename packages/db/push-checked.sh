#!/bin/sh
set -eu

# Applies the schema with drizzle-kit and fails loudly instead of waiting.
#
# - The pinned CLI can print a PostgreSQL error and still exit successfully,
#   so a success also needs its final "applied" message.
# - Without a terminal, the CLI waits forever at a confirmation prompt (a
#   change that would lose data, or a rename question). This script stops at
#   the first such prompt, says what it was, and exits non-zero. It never
#   answers "yes": input is closed.
# - PUSH_TIMEOUT (seconds, default 600) caps the whole run.
#
# PUSH_CMD is only for tests.
cmd=${PUSH_CMD:-pnpm db:push}
limit=${PUSH_TIMEOUT:-600}

log=$(mktemp)
tailer=
pid=
cleanup() {
  [ -z "$tailer" ] || kill "$tailer" 2>/dev/null || true
  [ -z "$pid" ] || kill "$pid" 2>/dev/null || true
  rm -f "$log"
}
trap cleanup EXIT

# Output is streamed so everything drizzle prints shows up in the logs.
: >"$log"
tail -n +1 -f "$log" &
tailer=$!

export NO_COLOR=1
eval "$cmd" </dev/null >"$log" 2>&1 &
pid=$!

fail() {
  sleep 1 # let the tailer print the last lines first
  {
    echo ""
    echo "SCHEMA SYNC STOPPED: $1"
    echo "$2"
  } >&2
  exit 1
}

prompt_pattern='Do you still want to push changes|created or renamed from another'
elapsed=0
while kill -0 "$pid" 2>/dev/null; do
  if grep -Eq "$prompt_pattern" "$log"; then
    lost=$(grep -E "about to (delete|truncate|change|alter)|data-loss|DATA LOSS" "$log" | head -n 5 || true)
    fail "the database change needs a decision, and no one can answer here." \
      "What drizzle asked (it would lose or rename data):
${lost:-  see the output above}
Nothing was changed. Back up the database, then either change the schema so
the step is safe (add a new column, copy the data, drop the old one in a later
release), or apply the change by hand with SQL and restart the stack."
  fi
  if [ "$elapsed" -ge "$limit" ]; then
    fail "no result after ${limit} seconds." \
      "Check that the database is reachable and not locked, then start the stack again."
  fi
  sleep 1
  elapsed=$((elapsed + 1))
done

status=0
wait "$pid" || status=$?
pid=
sleep 1
[ "$status" -eq 0 ] || fail "drizzle exited with code $status." "See the output above."
tail -n 1 "$log" | grep -Eq '^\[(✓|i)\] (Changes applied|No changes detected)$' ||
  fail "drizzle ended without confirming the changes were applied." "See the output above."
