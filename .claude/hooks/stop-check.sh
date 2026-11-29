#!/usr/bin/env bash
# Stop hook: lint and typecheck changed .ts/.tsx files before the agent
# finishes. Exit 2 sends the errors back to the agent so it fixes them.
set -uo pipefail

input=$(cat)
if echo "$input" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then
  exit 0
fi

cd "$(git rev-parse --show-toplevel)" || exit 0

web_files=()
db_changed=false
while IFS= read -r f; do
  [ -f "$f" ] || continue
  case "$f" in
    apps/web/*) web_files+=("${f#apps/web/}") ;;
    packages/db/*) db_changed=true ;;
  esac
done < <({ git diff --name-only HEAD; git ls-files --others --exclude-standard; } | sort -u | grep -E '\.(ts|tsx)$')

errors=""
if [ ${#web_files[@]} -gt 0 ]; then
  out=$(pnpm --filter @opentab/web exec eslint --no-warn-ignored -- "${web_files[@]}" 2>&1) || errors+="$out"$'\n'
  out=$(pnpm --filter @opentab/web exec tsc --noEmit 2>&1) || errors+="$out"$'\n'
fi
if [ "$db_changed" = true ]; then
  out=$(pnpm --filter @opentab/db exec tsc --noEmit 2>&1) || errors+="$out"$'\n'
fi

if [ -n "$errors" ]; then
  echo "Checks failed on changed files. Fix them before finishing:" >&2
  printf '%s' "$errors" | tail -n 60 >&2
  exit 2
fi
exit 0
