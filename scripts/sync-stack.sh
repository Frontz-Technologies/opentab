#!/usr/bin/env bash
# Brings stacked pull requests up to date, bottom first: GitHub merges each
# pull request's base branch into it. Merge only, never a rebase or a force
# push. GitHub applies an update a moment after `gh` returns, so the script
# waits until the branch has caught up before it moves to the PR above it.
# Stops at the first pull request GitHub refuses (for example on a conflict)
# or that does not catch up within a minute, and prints its number. A branch
# you have checked out needs `git pull` afterwards. The token needs the
# `workflow` scope once main changes .github/workflows: `gh auth refresh -s workflow`.
# Usage: scripts/sync-stack.sh <pr> [<pr>...]
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: scripts/sync-stack.sh <pr> [<pr>...]" >&2
  exit 2
fi

for pr in "$@"; do
  case "$pr" in
    '' | *[!0-9]*)
      echo "Not a pull request number: $pr" >&2
      exit 2
      ;;
  esac
done

# Succeeds when the PR branch is no longer behind its base branch.
wait_until_current() {
  local branches base head behind
  branches=$(gh pr view "$1" --json baseRefName,headRefName --jq '.baseRefName + " " + .headRefName')
  read -r base head <<<"$branches"
  [ -n "$base" ] && [ -n "$head" ] || return 1
  for _ in $(seq "${SYNC_STACK_TRIES:-30}"); do
    behind=$(gh api "repos/{owner}/{repo}/compare/$base...$head" --jq .behind_by)
    [ "$behind" = 0 ] && return 0
    sleep "${SYNC_STACK_WAIT:-2}"
  done
  return 1
}

for pr in "$@"; do
  echo "Updating #$pr"
  if ! { gh pr update-branch "$pr" && wait_until_current "$pr"; }; then
    echo "Stopped at #$pr" >&2
    exit 1
  fi
done
