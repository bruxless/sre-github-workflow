#!/usr/bin/env bash
# Check transferred bytes before extracting or using them. This is not a signature.
set -euo pipefail
mode=${1:?Missing mode}
cd "${2:?Missing transfer directory}"
case "$mode" in
  write)
    find . -type f ! -path './SHA256SUMS' -print0 | sort -z | xargs -0 -r sha256sum > SHA256SUMS
    test -s SHA256SUMS
    echo '✅ Transfer SHA-256 manifest generated'
    ;;
  verify)
    test -s SHA256SUMS || { echo '::error::Missing transfer SHA256SUMS; run the complete build again'; exit 1; }
    # Reject missing/extra files, in addition to checking all recorded hashes.
    actual=$(mktemp)
    trap 'rm -f "$actual"' EXIT
    find . -type f ! -path './SHA256SUMS' -print0 | sort -z | xargs -0 -r sha256sum > "$actual"
    cmp -s SHA256SUMS "$actual" || { echo '::error::Transfer integrity mismatch (SHA-256 or file list)'; exit 1; }
    echo '✅ Transfer SHA-256 checksums verified'
    ;;
  *) echo "Unknown checksum operation: $mode" >&2; exit 1 ;;
esac
