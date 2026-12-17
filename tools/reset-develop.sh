#!/usr/bin/env bash
set -u

# Usage: ./reset-microservices.sh [--apply] [--include-ignored] [branch] [repositories_directory]
# Default: preview only, develop, ~/repos.
apply=false
include_ignored=false
positional=()

for arg in "$@"; do
  case "$arg" in
    --apply) apply=true ;;
    --include-ignored) include_ignored=true ;;
    -h|--help)
      echo "Usage: $0 [--apply] [--include-ignored] [branch] [repositories_directory]"
      exit 0 ;;
    -*) echo "Unknown option: $arg" >&2; exit 1 ;;
    *) positional+=("$arg") ;;
  esac
done

if ((${#positional[@]} > 2)); then
  echo "Too many arguments. See --help." >&2
  exit 1
fi

BRANCH="${positional[0]:-develop}"
BASE_DIR="${positional[1]:-$HOME/repos}"
REMOTE_REF="refs/remotes/origin/$BRANCH"

git check-ref-format "refs/heads/$BRANCH" >/dev/null || {
  echo "Invalid branch: $BRANCH" >&2
  exit 1
}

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

clean_flags=(-fd)
if "$include_ignored"; then
  clean_flags+=(-x)
fi

if "$apply"; then
  echo "APPLY: local commits and working-tree changes on $BRANCH will be discarded."
else
  echo "PREVIEW: no local branch or working-tree changes will be discarded."
fi
if "$include_ignored"; then
  echo "WARNING: ignored files are included (e.g. .env, local settings, caches)."
fi

reset_repo() (
  cd -- "$BASE_DIR/$1" || return 1

  if [[ "$(git rev-parse --show-toplevel 2>/dev/null)" != "$(pwd -P)" ]]; then
    echo "ERROR: not a repository root."
    return 1
  fi

  if [[ "$(git branch --show-current)" != "$BRANCH" ]]; then
    echo "ERROR: expected checked-out branch '$BRANCH'; skipped."
    return 1
  fi

  # Do not destroy an in-progress Git operation.
  for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    if [[ -e "$(git rev-parse --git-path "$state")" ]]; then
      echo "ERROR: Git operation in progress ($state); skipped."
      return 1
    fi
  done

  # Fetch the exact branch, even if it was force-updated upstream.
  # Never reset to an old remote-tracking ref if the fetch fails.
  git fetch --no-tags origin "+refs/heads/$BRANCH:$REMOTE_REF" || return 1
  target=$(git rev-parse --verify "$REMOTE_REF^{commit}") || return 1

  echo "Remote target: $target"
  echo "Local commits not on origin/$BRANCH:"
  git log --oneline "$target..HEAD" || return 1
  echo "Local changes:"
  git status --short || return 1

  if ! "$apply"; then
    git clean -n "${clean_flags[@]}" || return 1
    return 0
  fi

  # Equivalent to recreating the checked-out branch at the remote commit.
  git reset --hard "$target" || return 1
  git clean "${clean_flags[@]}" || return 1

  [[ "$(git rev-parse HEAD)" == "$target" ]] || return 1
  [[ -z "$(git status --porcelain --untracked-files=normal)" ]] || {
    echo "ERROR: local changes remain (e.g. a nested repository or submodule)."
    return 1
  }
  echo "OK: $BRANCH matches origin/$BRANCH."
)

successful=0
failed=()

for repo in "${repos[@]}"; do
  printf '\n=== %s (%s) ===\n' "$repo" "$BRANCH"
  if reset_repo "$repo"; then
    ((successful+=1))
  else
    failed+=("$repo")
    echo "ERROR: repository skipped or not fully reset."
  fi
done

printf '\nSuccessful: %d/%d | Failed: %d\n' "$successful" "${#repos[@]}" "${#failed[@]}"
if ((${#failed[@]})); then
  printf 'Failed: %s\n' "${failed[@]}"
  exit 1
fi