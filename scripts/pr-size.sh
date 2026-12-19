#!/usr/bin/env bash
# Counts the lines of code a branch changes against a base (default origin/main).
# Prints the total and the ten largest files; exits 1 above the limit.
# Not counted: tests, fixtures, e2e, translations, migrations, lockfiles, markdown.
# Usage: scripts/pr-size.sh [base]
set -euo pipefail

base="${1:-origin/main}"
limit=800

skip='(^|/)__tests__/|(^|/)__fixtures__/|(^|/)fixtures?/|[.](test|spec)[.][^/]*$|^e2e/|^apps/web/messages/|^packages/db/migrations/|(^|/)(pnpm-lock[.]yaml|package-lock[.]json|yarn[.]lock|bun[.]lockb?)$|[.]md$'

# A stacked branch can share two merge bases with the base; base...HEAD then
# picks one and counts lines the base already has. Diff against the merge instead.
range=("$base...HEAD")
if [ "$(git merge-base --all "$base" HEAD | wc -l)" -gt 1 ]; then
  merged=$(git merge-tree --write-tree "$base" HEAD | head -n 1) || true
  [ -z "$merged" ] || range=("$base" "$merged")
fi

# -M makes a pure rename count 0 and a rename with edits count only the edits.
# -z prints a rename as "added<TAB>deleted<TAB><NUL>old<NUL>new<NUL>"; tr turns
# the NULs into newlines, so awk reads the old and new path from the next lines.
counted=$(git diff --numstat -M -z "${range[@]}" | tr '\0' '\n' |
  awk -F'\t' -v skip="$skip" '
    function emit(add, del, path) {
      if (add != "-" && add + del > 0 && path !~ skip) print add + del "\t" path
    }
    pending == 2 { pending = 1; next }
    pending == 1 { pending = 0; emit(add, del, $0); next }
    NF < 3 { next }
    $3 == "" { pending = 2; add = $1; del = $2; next }
    { emit($1, $2, $3) }')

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
