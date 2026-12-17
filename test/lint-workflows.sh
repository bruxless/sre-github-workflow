#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# actionlint 1.7.12 does not recognize GitHub's $/ self-repository syntax.
# Only normalize a disposable lint copy, never the committed workflows.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/.github/workflows" "$tmp/ci"
cp "$root"/.github/workflows/*.yml "$tmp/.github/workflows/"
rm "$tmp/.github/workflows/js-qa-ci-default.yml"
# Copy action metadata at its original relative path for interface validation.
while IFS= read -r -d '' file; do
  relative=${file#"$root/"}
  mkdir -p "$tmp/$(dirname "$relative")"
  cp "$file" "$tmp/$relative"
done < <(find "$root/ci" -name action.yml -type f -not -path '*/node_modules/*' -print0)
find "$tmp" -name '*.yml' -type f -exec sed -i 's|\(uses: \)\$/|\1./|' {} +
# Older actionlint runner-label lists do not know the new GitHub runner yet.
cat > "$tmp/.github/actionlint.yaml" <<'CONFIG'
self-hosted-runner:
  labels: [ubuntu-26.04]
CONFIG
(
  cd "$tmp"
  git init -q
  # Inline Bash in workflow steps is checked via actionlint's ShellCheck integration.
  actionlint -color -pyflakes='' -shellcheck=shellcheck .github/workflows/*.yml
)
# Check maintained standalone scripts as well (including this script).
find "$root/ci" "$root/test" "$root/scripts" "$root/tools" -name '*.sh' -type f -not -path '*/node_modules/*' -print0 | xargs -0 -r shellcheck --severity=warning
