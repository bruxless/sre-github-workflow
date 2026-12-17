#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init --bare -q "$work/remote.git"
git init -q -b develop "$work/local"
cd "$work/local"
git config user.name 'CI Test'
git config user.email 'ci@example.invalid'
git remote add origin "$work/remote.git"
mkdir scripts
cp "$root/scripts/release-ci.sh" scripts/
printf '2.0.0\n' > VERSION
printf '## 2.0.0\n' > CHANGELOG.md
git add .
git commit -qm initial
git push -q origin HEAD:refs/heads/v2
printf '## Unreleased\n' > CHANGELOG.md
if bash scripts/release-ci.sh; then echo 'Missing release section unexpectedly accepted' >&2; exit 1; fi
git checkout -- CHANGELOG.md
bash scripts/release-ci.sh
if git show-ref --verify --quiet refs/tags/v2.0.0; then echo "Dry run created a tag" >&2; exit 1; fi
bash scripts/release-ci.sh --apply
test "$(git rev-parse HEAD)" = "$(git rev-parse 'v2.0.0^{}')"
test "$(git cat-file -t v2.0.0)" = tag
if bash scripts/release-ci.sh --apply; then echo 'Duplicate tag unexpectedly accepted' >&2; exit 1; fi
printf '2.0.1\n' > VERSION
printf '## 2.0.1\n' >> CHANGELOG.md
git add VERSION CHANGELOG.md
git commit -qm patch
bash scripts/release-ci.sh --apply
test "$(git rev-parse HEAD)" = "$(git ls-remote origin refs/heads/v2 | cut -f1)"
git checkout -q --detach 'v2.0.0^{}'
printf '2.0.2\n' > VERSION
printf '## 2.0.2\n' >> CHANGELOG.md
git add VERSION CHANGELOG.md
git commit -qm divergent
if bash scripts/release-ci.sh --apply; then echo 'Divergent v2 unexpectedly accepted' >&2; exit 1; fi
