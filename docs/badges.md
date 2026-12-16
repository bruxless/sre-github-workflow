# Private CI badges

The Maven and npm CI workflows can publish individual SVG badges to the same private repository. No GitHub Pages site, public badge service, external storage, new runtime dependency or additional job is required. The legacy standalone JavaScript QA workflow is unchanged.

## Enable

Add to the project `.github/ci-config.yaml`:

```yaml
badges:
  enabled: true
```

The default is `false`. Publication is refused if the destination repository is not private. The caller must grant the existing CI permissions `contents: write` and `actions: write`. Finalize now requests both permissions (including when badges are disabled, because reusable job permissions are static). All other job permissions and the Publish gate are unchanged. No GitHub App credentials, AWS credentials or additional secrets are needed for badges. Sonar metrics use the existing Sonar token in Builder Quality only.

Run the CI on `main` or `develop`. Finalize creates `ci-badges` automatically if it does not exist. Keep that branch writable by GitHub Actions. Its generated directories are replaced on each eligible run, so do not edit their contents manually.

```text
ci-badges
├── develop/
│   ├── README.md
│   ├── metrics.json
│   ├── unit-tests.svg
│   ├── integration-tests.svg
│   └── ...
└── main/
    └── ...
```

Each directory has a small Markdown overview and a JSON snapshot for later reuse. Only exact `main` and `develop` branches are tracked. Tags, feature branches and branch families such as `release/*` are not tracked. Updates use the built-in `GITHUB_TOKEN` and do not normally trigger push workflows. For additional protection against manual pushes, exclude `ci-badges` from the caller's push branch patterns if desired (`branches: ['**', '!ci-badges']`).

## README integration

The native workflow badge is recommended for the overall workflow result. Replace `REPOSITORY` with the actual repository name, and `build.yml` with its CI workflow filename if different.

```markdown
[![Build](https://github.com/bruxless/REPOSITORY/actions/workflows/build.yml/badge.svg?branch=develop)](https://github.com/bruxless/REPOSITORY/actions/workflows/build.yml?query=branch%3Adevelop)
[![Unit Tests](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/unit-tests.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
[![Integration Tests](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/integration-tests.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
[![Coverage](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/coverage.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
```

Change `develop` to `main` for the other branch. The generated `README.md` also uses relative image paths in the badge branch itself. Test authenticated cross-branch image rendering in a private repository before copying these examples everywhere; image proxies may not have repository access. Do not copy temporary signed raw URLs, private keys or tokens into Markdown. Link to the private branch overview from Slack or Notion; their image proxies may not render the private SVGs.

## Metrics and status semantics

| File (without `.svg`) | Source |
| --- | --- |
| `build` | Upstream CI job results at Finalize (the native GitHub workflow badge includes Finalize itself) |
| `version` | Resolved project version |
| `release` | Latest published GitHub Release, not necessarily the branch version |
| `unit-tests`, `integration-tests` | Surefire / Failsafe for Maven; Vitest / Cypress JUnit XML for npm |
| `coverage`, `new-coverage`, `quality-gate`, `security-rating`, `reliability`, `maintainability`, `duplications`, `technical-debt` | Sonar analysis for the current run, when enabled and accessible |
| `eslint` | npm lint step outcome |
| `hadolint` | Dockerfile lint step outcome using the existing threshold |
| `trivy-dependencies`, `trivy-docker`, `trivy-helm` | Existing Trivy scan results, with the configured severity filters, ignore file and blocking policies |

Tests count actual testcase nodes rather than nested suite totals. Native Maven report directories take precedence over copied reports; custom Maven `test-reports` are not attributed to either badge when their type is ambiguous. npm recognizes `target/tests/unit/**/junit*.xml` and `target/tests/cypress/**/junit*.xml`. Failed test steps remain red even if the report is incomplete. An absent report, empty report or unavailable result is not a successful test result. Skipped tests are orange. A skipped job or step is gray (`Not run`), except disabled or inapplicable scan badges, which are omitted. Coverage is green at 80% or higher, orange at 60–79.9%, red below 60%; these thresholds are informative and independent of the Sonar Quality Gate.

The Sonar measures API returns the latest analysis of a branch. The collection checks the scanner's CE task and analysis ID against the latest analysis before and after reading measures, and verifies the revision if returned by the API. If the analysis is not available or has been superseded, unavailable metrics stay gray. The Quality Gate result is requested for the specific analysis ID. No Sonar token is written to badges or metrics.

Trivy counts findings (not necessarily unique CVEs) under the existing scan policy. Zero retained findings does not mean an image or dependency has no vulnerabilities. Counts reflect filters and exceptions; `metrics.json` includes the scan policies and aggregate counts. No vulnerability details, logs or credentials are published. Blocking findings, scanner errors and critical findings are red; other non-blocking findings are orange. Hadolint and ESLint show policy/command outcomes, not a claim that there are zero warnings.

## Failure and concurrency

The badge step runs before temporary artifact cleanup and the final Slack notification, even if an upstream job fails, provided Initialize returned a valid configuration. Publication is best effort. A failure to read metrics or write badges does not change the CI result. A hard cancellation or lost runner can prevent Finalize from running. Unknown results never reuse an old successful measurement from another run.

GitHub's Git Data API replaces only the selected branch directory in a single non-force ref update. The source branch head, run number and rerun attempt are checked to avoid overwriting newer snapshots. Concurrent ref changes are retried; the other branch directory is preserved. If publishing fails, previously published badges remain visible; consult the native workflow badge and the snapshot's run link and timestamp to check freshness.

## Validation and rollout

Start with WebConsole on `develop`, verify the badge branch, inspect `metrics.json` and confirm authenticated README rendering. Then validate a Maven project, a failed test or scan, and the independent `main` directory. The cross-repository dashboard is intentionally deferred. The JSON snapshot provides its input without needing to redesign the pipeline.
