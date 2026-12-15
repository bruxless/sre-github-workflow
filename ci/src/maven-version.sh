#!/usr/bin/env bash

# Strip Maven ANSI formatting from evaluated project properties.
maven_property() (
    set -o pipefail
    local value
    value=$(mvn -B -q help:evaluate "-Dexpression=$1" -DforceStdout --file "$POM_FILE" \
        | sed -E $'s/\033\\[[0-9;]*m//g') || return 1
    printf '%s\n' "$value"
)

# Reject unsafe or multiline version output before use.
maven_version() (
    local value
    value=$(maven_property project.version) || return 1
    if [[ ! "$value" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
        echo "Invalid Maven project version" >&2
        return 1
    fi
    printf '%s\n' "$value"
)
