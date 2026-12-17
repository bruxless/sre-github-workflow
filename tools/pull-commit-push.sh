#!/usr/bin/env bash
set -u

# Usage: ./commit-push-microservices.sh [message] [branch] [repositories_directory]
MESSAGE="${1:-ci: update configuration}"
BRANCH="${2:-develop}"
BASE_DIR="${3:-$HOME/repos}"

repos=(
  backend-java-patientmanager
  backend-java-devicemanager
  backend-java-recordsetmanager
  backend-java-sleepsessionmanager
  backend-java-sdigateway
  backend-java-ingester
  backend-java-notifier
  backend-java-bruxismdetector
  qa-java-recordgenerator
  backend-js-webconsole
  backend-keycloak
)

pushed=0
skipped=0
failed=()

for repo in "${repos[@]}"; do
  printf '\n=== %s (%s) ===\n' "$repo" "$BRANCH"
  dir="$BASE_DIR/$repo"

  if [[ ! -d "$dir/.git" && ! -f "$dir/.git" ]]; then
    echo "ERROR: repository not found."
    failed+=("$repo")
    continue
  fi

  if [[ "$(git -C "$dir" branch --show-current)" != "$BRANCH" ]]; then
    echo "ERROR: not on branch $BRANCH."
    failed+=("$repo")
    continue
  fi

  # Synchronize without creating a merge commit or overwriting local changes.
  if ! git -C "$dir" pull --ff-only --no-rebase origin "$BRANCH"; then
    echo "ERROR: pull failed. Resolve the local situation before committing."
    failed+=("$repo")
    continue
  fi

  if ! status=$(git -C "$dir" status --porcelain); then
    failed+=("$repo")
    continue
  fi

  if [[ -z "$status" ]]; then
    echo "SKIP: no changes."
    ((skipped+=1))
    continue
  fi

  # Include all local changes in this repository.
  if git -C "$dir" add -A &&
     git -C "$dir" commit -m "$MESSAGE" &&
     git -C "$dir" push origin "$BRANCH"; then
    ((pushed+=1))
    echo "OK: committed and pushed."
  else
    failed+=("$repo")
    echo "ERROR: commit or push failed. Check the local repository."
  fi
done

printf '\nPushed: %d | Unchanged: %d | Failed: %d\n' "$pushed" "$skipped" "${#failed[@]}"
if ((${#failed[@]})); then
  printf 'Failed: %s\n' "${failed[@]}"
  exit 1
fi