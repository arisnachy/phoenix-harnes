#!/usr/bin/env bash
set -euo pipefail

guardian=$(cd -- "$(dirname -- "$0")" && pwd)/phoenix-branch-guardian.sh
repo=$(mktemp -d)
trap 'rm -rf -- "$repo"' EXIT
cd "$repo"
git init --quiet
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
empty=$(git mktree </dev/null)
main=$(printf 'MAIN\n' | git commit-tree "$empty")
stable=$(printf 'STABLE\n' | git commit-tree "$empty")
git update-ref refs/remotes/origin/main "$main"
git update-ref refs/remotes/origin/stable "$stable"
git update-ref HEAD "$stable"
[[ "$main" != "$stable" ]]
bash "$guardian" audit
bash "$guardian" promotion
blob=$(printf 'changed\n' | git hash-object -w --stdin)
changed_tree=$(printf '100644 blob %s\tfixture.txt\n' "$blob" | git mktree)
changed=$(printf 'change\n' | git commit-tree "$changed_tree" -p "$stable")
git update-ref refs/remotes/origin/stable "$changed"
git update-ref HEAD "$changed"
if bash "$guardian" audit; then exit 1; fi
if bash "$guardian" promotion; then exit 1; fi
git update-ref refs/remotes/origin/main "$changed"
bash "$guardian" audit
bash "$guardian" promotion
# A later MAIN change must not block an already reviewed immutable promotion.
newer=$(printf 'newer MAIN\n' | git commit-tree "$empty" -p "$changed")
git update-ref refs/remotes/origin/main "$newer"
bash "$guardian" promotion "$changed"
if bash "$guardian" promotion; then exit 1; fi
if bash "$guardian" promotion "$main"; then exit 1; fi
if bash "$guardian" promotion invalid; then exit 1; fi
git update-ref -d refs/remotes/origin/main
if bash "$guardian" audit; then exit 1; fi
if bash "$guardian" invalid; then exit 1; fi
printf 'All branch guardian fixtures passed.\n'
