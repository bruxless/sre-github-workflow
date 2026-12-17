# Configuration stabilization validation

[Back to README](../README.md) · [Configuration](configuration.md) · [Framework quality](framework-quality.md)

Base: 2.0.0 Sonar resilience candidate. This revision keeps the public consumer
workflow interface and schema version 1. Existing project callers and secrets
remain compatible. Publication/concurrency, evidence branch selection, Trivy
enforcement, Sonar gate settings and the nine-job CI graph are unchanged.

## Local validation

Executed against this candidate on 2026-12-17 with the existing installed,
lockfile-based tooling. No production service was contacted and no release was
published.

| Check | Result |
| --- | --- |
| Actionlint and ShellCheck | Passed (legacy QA excluded from actionlint, as documented) |
| Bash syntax | Passed |
| ESLint | Passed |
| Ruff | Passed |
| Vitest | 177/177 in 22 files |
| JavaScript line coverage (V8) | 61.2% |
| Python unittest | 9/9 |
| Python line coverage | 72.9% |
| Release tooling | Passed; temporary local/bare repositories only |
| CycloneDX (runtime, test tools and Python tooling) | Three inventories generated |
| Trivy SBOM scans | Three targets, zero HIGH/CRITICAL findings, zero execution errors |
| Quality summary and SVG badges | Generated and checked |
| SonarCloud and remote GitHub Actions | Not run locally |

The local Trivy scan reused the cached vulnerability database updated
2026-12-17 at 13:12 UTC; the production workflow's database refresh behavior is
unchanged. Third-party npm SBOM detection warnings remain; a zero-finding scan
does not prove absence of all vulnerabilities. Coverage is measured, not a
minimum gate. The existing V8 CLI subprocess coverage limitation still applies.

The new regressions test optional Slack and skipped destinations, Grafana
input/variable precedence, reporting eligibility (including exact branch and
tag handling), the real Initialize output contract and wiring to all downstream
collectors. Existing publication, retry and security tests still execute.

## Remaining promotion checks

1. Deploy this candidate to the central validation branch and execute
   `CI tests` with authenticated SonarCloud enabled.
2. Start fresh Maven and npm consumer runs (do not mix transfer artifacts or
   Initialize outputs from earlier framework revisions). Review reporting with
   badges, evidence and metrics enabled independently.
3. Validate real release evidence and registry digests before publishing the
   immutable version tag. No tag or remote reference is changed by this archive.
