#!/usr/bin/env bash
# Counts the lines of code a branch changes against a base (default origin/main).
# Prints the total and the ten largest files; exits 1 above the limit.
# Not counted: tests, fixtures, e2e, translations, migrations, lockfiles, markdown.
# Usage: scripts/pr-size.sh [base]
set -euo pipefail

base="${1:-origin/main}"
limit=500

skip='(^|/)__tests__/|(^|/)__fixtures__/|(^|/)fixtures?/|[.](test|spec)[.][^/]*$|^e2e/|^apps/web/messages/|^packages/db/migrations/|(^|/)(pnpm-lock[.]yaml|package-lock[.]json|yarn[.]lock|bun[.]lockb?)$|[.]md$'

counted=$(git -c core.quotepath=off diff --numstat --no-renames "$base...HEAD" |
  awk -F'\t' -v skip="$skip" '$1 != "-" && $0 !~ /^$/ && $3 !~ skip { print $1 + $2 "\t" $3 }')

total=$(printf '%s\n' "$counted" | awk -F'\t' 'NF { n += $1 } END { print n + 0 }')

echo "Lines of code changed against $base: $total (limit $limit)"
if [ -n "$counted" ]; then
  echo "Largest files:"
  printf '%s\n' "$counted" | sort -t "$(printf '\t')" -k1,1nr | head -n 10 | awk -F'\t' '{ printf "  %6d  %s\n", $1, $2 }'
fi

if [ "$total" -gt "$limit" ]; then
  echo "Too big: split this PR, or ask the owner for the size-approved label."
  exit 1
fi
