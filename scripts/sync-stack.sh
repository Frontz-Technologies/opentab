#!/usr/bin/env bash
# Brings stacked pull requests up to date, bottom first: GitHub merges each
# pull request's base branch into it. Merge only, never a rebase or a force
# push. Stops at the first pull request GitHub refuses, for example on a
# conflict, and prints its number. A branch you have checked out needs
# `git pull` afterwards.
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

for pr in "$@"; do
  echo "Updating #$pr"
  gh pr update-branch "$pr" || {
    echo "Stopped at #$pr" >&2
    exit 1
  }
done
