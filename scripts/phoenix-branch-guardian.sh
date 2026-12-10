#!/usr/bin/env bash
set -euo pipefail

case "${1:-audit}" in
  audit) candidate=refs/remotes/origin/stable ;;
  promotion) candidate=HEAD ;;
  *) echo 'Usage: phoenix-branch-guardian.sh [audit|promotion]' >&2; exit 2 ;;
esac
main_tree=$(git rev-parse --verify 'refs/remotes/origin/main^{tree}')
candidate_tree=$(git rev-parse --verify "$candidate^{tree}")
printf 'MAIN tree: %s\nCandidate tree: %s\n' "$main_tree" "$candidate_tree"
if [[ "$main_tree" != "$candidate_tree" ]]; then
  git diff --stat "$main_tree" "$candidate_tree"
  echo '::error::PHOENIX branch parity failed. Promote the reviewed MAIN tree; reconcile conflicts without dropping either history.' >&2
  exit 1
fi
printf 'PHOENIX tree parity verified.\n'
