#!/usr/bin/env bash

# Strip Maven ANSI formatting and reject unsafe or multiline output before use.
maven_version() (
    set -o pipefail
    local value
    value=$(mvn -B -q help:evaluate -Dexpression=project.version -DforceStdout --file "$POM_FILE" \
        | sed -E $'s/\033\\[[0-9;]*m//g') || return 1
    if [[ ! "$value" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
        echo "Invalid Maven project version" >&2
        return 1
    fi
    printf '%s\n' "$value"
)
