#!/usr/bin/env bash
# PostToolUse hook for Edit and Write: format the edited file with Prettier.
# Formatting never blocks the agent, so this always exits 0.
set -uo pipefail

input=$(cat)
path=$(printf '%s' "$input" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{try{console.log(JSON.parse(d).tool_input?.file_path??'')}catch{console.log('')}})")

[ -n "$path" ] && [ -f "$path" ] || exit 0

case "${path##*.}" in
  ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|css)
    cd "$(git rev-parse --show-toplevel)" || exit 0
    pnpm exec prettier --write --log-level=warn "$path" >/dev/null 2>&1 || true
    ;;
esac
exit 0
