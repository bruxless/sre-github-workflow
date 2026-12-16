#!/usr/bin/env bash
set -u

# Usage: bash relaunch-build.sh [repositories_directory] [branch]
# Optional: SKIP_REPOS="repo1 repo2" bash relaunch-build.sh
BASE_DIR="${1:-$HOME/repos}"
BRANCH="${2:-develop}"
MESSAGE="ci: trigger build"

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
  backend-java-keycloak
)

# Optionally restrict execution to repositories supplied after the branch.
if (($# > 2)); then
  repos=("${@:3}")
fi

git check-ref-format --branch "$BRANCH" >/dev/null || exit 1

trigger_build() (
  local repo="$1" directory="$BASE_DIR/$1" temporary='' parent commit

  # Reuse the local Git configuration when possible. Otherwise use a disposable
  # bare repository, without creating a checkout in the user's repositories.
  if [[ ! -d "$directory" ]]; then
    temporary=$(mktemp -d) || return 1
    trap 'rm -rf -- "$temporary"' EXIT
    directory="$temporary"
    git init --bare --quiet "$directory" || return 1
    git -C "$directory" remote add origin "git@github.com:bruxless/${repo}.git" || return 1
    echo "Local repository not found; using a temporary remote-only repository."
    git -C "$directory" fetch --no-tags --depth=1 origin "refs/heads/$BRANCH" || return 1
  else
    git -C "$directory" rev-parse --git-dir >/dev/null || return 1
    git -C "$directory" fetch --no-tags origin "refs/heads/$BRANCH" || return 1
  fi

  # Build an empty commit from exactly the remote commit's tree and parent.
  # The current checkout, index and local branches are never used or modified.
  parent=$(git -C "$directory" rev-parse --verify FETCH_HEAD) || return 1
  commit=$(git -C "$directory" commit-tree "$parent^{tree}" -p "$parent" -m "$MESSAGE") || return 1
  git -C "$directory" push origin "$commit:refs/heads/$BRANCH" || return 1
  echo "OK: empty commit pushed ($commit)."
)

succeeded=()
failed=()
skipped=()

for repo in "${repos[@]}"; do
  case " ${SKIP_REPOS:-} " in
    *" $repo "*) skipped+=("$repo"); continue ;;
  esac
  printf '\n=== %s (%s) ===\n' "$repo" "$BRANCH"
  if trigger_build "$repo"; then
    succeeded+=("$repo")
  else
    failed+=("$repo")
    echo "ERROR: no successful push."
  fi
done

printf '\nPushed: %d/%d\n' "${#succeeded[@]}" "${#repos[@]}"
if ((${#skipped[@]})); then
  printf 'Explicitly skipped: %s\n' "${skipped[@]}"
fi
if ((${#failed[@]})); then
  printf 'Failed: %s\n' "${failed[@]}"
  exit 1
fi

