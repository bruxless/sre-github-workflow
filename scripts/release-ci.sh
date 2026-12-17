#!/usr/bin/env bash
set -euo pipefail

# Run from a clean checkout of the exact commit validated by CI.
root=$(git rev-parse --show-toplevel)
cd "$root"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --apply ) ]]; then
  echo 'Usage: scripts/release-ci.sh [--apply]' >&2
  exit 2
fi
version=$(cat VERSION)
if [[ ! "$version" =~ ^2\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo 'VERSION must be a stable V2 semantic version (2.x.y)' >&2
  exit 1
fi
if ! grep -Fxq "## $version" CHANGELOG.md; then
  echo "CHANGELOG.md must contain a release section: ## $version" >&2
  exit 1
fi
tag="v$version"
commit=$(git rev-parse HEAD)
if [[ -n $(git status --porcelain) ]]; then
  echo 'The working tree must be clean' >&2
  exit 1
fi
# Never overwrite a release tag, including one present only on the remote.
if git show-ref --verify --quiet "refs/tags/$tag"; then
  echo "Local tag $tag already exists" >&2
  exit 1
fi
remote_tag=$(git ls-remote --refs origin "refs/tags/$tag" "refs/tags/v2")
if [[ -n "$remote_tag" ]]; then
  echo 'A release tag or conflicting v2 tag already exists' >&2
  exit 1
fi
# v2 is the existing compatibility BRANCH, not a second tag of the same name.
git fetch --no-tags origin '+refs/heads/*:refs/remotes/origin/*'
if git show-ref --verify --quiet refs/remotes/origin/v2 && ! git merge-base --is-ancestor refs/remotes/origin/v2 "$commit"; then
  echo 'Refusing a non-fast-forward update of the v2 branch' >&2
  exit 1
fi
printf 'Release %s at %s; advance origin/v2 atomically.\n' "$tag" "$commit"
if [[ $# -eq 0 ]]; then
  echo 'Dry run: no tag created and no remote reference modified.'
  exit 0
fi
git tag -a "$tag" "$commit" -m "CI/CD $tag"
if ! git push --atomic origin "refs/tags/$tag:refs/tags/$tag" "$commit:refs/heads/v2"; then
  git tag -d "$tag" >/dev/null
  echo 'Atomic push failed; local tag removed. Check remote refs before retrying.' >&2
  exit 1
fi
