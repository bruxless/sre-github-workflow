#!/usr/bin/env bash
set -euo pipefail

# Maven may emit ANSI color codes even in batch mode.
version() {
    mvn -B -q help:evaluate -Dexpression=project.version -DforceStdout --file "$POM_FILE" \
        | sed -E $'s/\033\\[[0-9;]*m//g'
}

set_# Maven may emit ANSI color codes even in batch mode.
version() {
    mvn -B versions:set -Pci -DgenerateBackupPoms=false "$1" --file "$POM_FILE"
}

commit_# Maven may emit ANSI color codes even in batch mode.
version() {
    local value="$1"
    # Escape sed replacement characters.
    local escaped
    escaped=$(printf '%s' "$value" | sed 's/[\\&|]/\\&/g')
    sed -i "s|^> version.*|> version: $escaped|g" README.md
    git add -u
    if ! git diff --cached --quiet; then
        git commit -m "Updating to version '$value'"
    fi
}

git config user.name bruxless-actions
git config user.email github-actions@bruxless.com

# Work from the same fetched branch snapshot throughout the release.
git switch -C "$DESTINATION_BRANCH" "refs/remotes/origin/$DESTINATION_BRANCH"
git merge --no-ff --no-edit "refs/remotes/origin/$SOURCE_BRANCH"

# Prepare the release version and validate the changelog before creating the tag.
if [[ -z "$DESTINATION_VERSION" ]]; then
    set_version -DremoveSnapshot
else
    set_version "-DnewVersion=$DESTINATION_VERSION"
fi
release_version=$(version)
[[ -n "$release_version" && "$release_version" != *$'\n'* && "$release_version" != *-SNAPSHOT ]]
git check-ref-format "refs/tags/$release_version"
if git show-ref --verify --quiet "refs/tags/$release_version"; then
    echo "Release tag already exists: $release_version" >&2
    exit 1
fi
grep -Fq -- "[$release_version]" CHANGELOG.md || { echo 'CHANGELOG should be updated' >&2; exit 1; }
commit_version "$release_version"
git tag -a -m "tag version '$release_version'" -- "$release_version"

# Merge the release back into the development branch before selecting its next version.
git switch -C "$SOURCE_BRANCH" "refs/remotes/origin/$SOURCE_BRANCH"
git merge --no-ff --no-edit "refs/heads/$DESTINATION_BRANCH"

if [[ -z "$SOURCE_VERSION" ]]; then
    mvn -B release:update-versions -DgenerateBackupPoms=false -DautoVersionSubmodules=true --file "$POM_FILE"
else
    set_version "-DnewVersion=$SOURCE_VERSION"
fi
next_version=$(version)
[[ -n "$next_version" && "$next_version" != *$'\n'* ]]
commit_version "$next_version"

# The workflow owns the only remote write operation (the atomic push).
printf 'destination_version=%s\nsource_version=%s\n' "$release_version" "$next_version" >> "$GITHUB_OUTPUT"
