# Private CI badges

The Maven and npm CI workflows can publish individual SVG badges to the same private repository. No GitHub Pages site, public badge service, external storage, new runtime dependency or additional job is required. The legacy standalone JavaScript QA workflow is unchanged.

## Enable

Add to the project `.github/ci-config.yaml`:

```yaml
badges:
  enabled: true
```

The default is `false`. When enabled, the CI collects and reports current-run indicators in Slack and the Actions summary on every ref, including Dependabot and feature branches. Persistent SVG publication remains restricted to exact `main` and `develop` branches. Publication is refused if the destination repository is not private. The caller must grant the existing CI permissions `contents: write` and `actions: write`. Finalize now requests both permissions (including when badges are disabled, because reusable job permissions are static). All other job permissions and the Publish gate are unchanged. No GitHub App credentials, AWS credentials or additional secrets are needed for badges. Sonar metrics use the existing Sonar token in Builder Quality only.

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

Each directory has a small Markdown overview and a JSON snapshot for later reuse. Only exact `main` and `develop` branches are persisted in `ci-badges`. Other refs receive per-run reporting only, without SVGs or a badge-branch link. Updates use the built-in `GITHUB_TOKEN` and do not normally trigger push workflows. For additional protection against manual pushes, exclude `ci-badges` from the caller's push branch patterns if desired (`branches: ['**', '!ci-badges']`).

## README integration

The native workflow badge is recommended for the overall workflow result. Replace `REPOSITORY` with the actual repository name, and `build.yml` with its CI workflow filename if different.

```markdown
[![Build](https://github.com/bruxless/REPOSITORY/actions/workflows/build.yml/badge.svg?branch=develop)](https://github.com/bruxless/REPOSITORY/actions/workflows/build.yml?query=branch%3Adevelop)
[![Unit Tests](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/unit-tests.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
[![Integration Tests](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/integration-tests.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
[![Coverage](https://github.com/bruxless/REPOSITORY/raw/refs/heads/ci-badges/develop/coverage.svg)](https://github.com/bruxless/REPOSITORY/tree/ci-badges/develop)
```

Change `develop` to `main` for the other branch. The generated `README.md` also uses relative image paths in the badge branch itself. Test authenticated cross-branch image rendering in a private repository before copying these examples everywhere; image proxies may not have repository access. Do not copy temporary signed raw URLs, private keys or tokens into Markdown. Link to the private branch overview from Slack or Notion; their image proxies may not render the private SVGs.

The evidence and InfluxDB exporters retain their own branch selection. Their metric collection does not require badges to be enabled.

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

Tests count actual testcase nodes rather than nested suite totals. Native Maven XML reports take precedence over same-name copies within the same module. Shared `test-reports` directories classify reports by the simple class name (Surefire `*Test`, `*Tests`, `*TestCase`, `Test*`; Failsafe `*IT`, `*ITCase`, `IT*`); unmatched names are not attributed. Maven snapshots unit and integration counts immediately after their respective test steps and merges them after install, including on failure. Empty native directories do not hide shared reports. npm recognizes `target/tests/unit/**/junit*.xml` and `target/tests/cypress/**/junit*.xml`. Failed test steps remain red even if the report is incomplete. An absent report, empty report or unavailable result is not a successful test result. Skipped tests are orange. A skipped job or step is gray (`Not run`), except disabled or inapplicable scan badges, which are omitted. Coverage is green at 80% or higher, orange at 60–79.9%, red below 60%; these thresholds are informative and independent of the Sonar Quality Gate. New coverage is `N/A` when the current Sonar analysis explicitly reports zero new lines to cover and no new coverage value; missing data remains `Unknown`.

The Sonar measures API returns the latest analysis of a branch. The collection checks the scanner's CE task and analysis ID against the latest analysis before and after reading measures, and verifies the revision if returned by the API. If the analysis is not available or has been superseded, unavailable metrics stay gray. The Quality Gate result is requested for the specific analysis ID. No Sonar token is written to badges or metrics.

Trivy counts findings (not necessarily unique CVEs) under the existing scan policy. Zero retained findings does not mean an image or dependency has no vulnerabilities. Counts reflect filters and exceptions; `metrics.json` includes the scan policies and aggregate counts. No vulnerability details, logs or credentials are published. Blocking findings, scanner errors and critical findings are red; other non-blocking findings are orange. Hadolint and ESLint show policy/command outcomes, not a claim that there are zero warnings.

## Failure and concurrency

The badge step runs before temporary artifact cleanup and the final Slack notification, even if an upstream job fails, provided Initialize returned a valid configuration. Publication is best effort. A failure to read metrics or write badges does not change the CI result. A hard cancellation or lost runner can prevent Finalize from running. Unknown results never reuse an old successful measurement from another run.

GitHub's Git Data API replaces only the selected branch directory in a single non-force ref update. The source branch head, run number and rerun attempt are checked to avoid overwriting newer snapshots. Concurrent ref changes are retried; the other branch directory is preserved. If publishing fails, previously published badges remain visible; consult the native workflow badge and the snapshot's run link and timestamp to check freshness.

## Workflow run summary

Finalize writes a **CI Metrics & Badges** section to the GitHub Actions Job Summary for every run with badges enabled. The table shows all applicable badge values with their status colors. When publication succeeds, it also embeds the private SVGs using the exact badge commit SHA and links to that commit's overview and `metrics.json`. Older run summaries therefore do not point to the moving `ci-badges` branch. The inline text remains useful if GitHub's image rendering cannot access private SVGs; verify image rendering in an authenticated run. No signed URLs or secrets are embedded. If publication is ineligible, fails or is superseded, the summary retains the current run's values without image links. The existing CI result summary, Slack notifications, quality gates and configuration are unchanged.

## Compact Slack notification

When badges are enabled, the existing final CI message on every ref includes a compact native Slack section with Tests, Quality and Security. The unsuccessful-job details, release-channel notification and final message update order are unchanged. The message shows the current attempt number. Disabled or inapplicable indicators are omitted. Values and colors are reused from the current run's SVG badge data, including Trivy severity counts and unknown or failed checks. The existing run link is preserved; a SonarCloud link is added when the analysis metadata is available and a CI Badges link is added after successful publication. No image upload, new secret, Slack scope, API call for metrics or runtime dependency is needed.

Finalize reads a local, run-specific snapshot of the badge metrics before publishing its existing Slack message. If remote badge publication is ineligible or fails, the current metrics are still shown without the badge branch link. If the snapshot is missing or invalid, the original notification is sent unchanged. The feature remains best effort and never reuses a previous run's metrics. Use only Slack channels authorized to receive private CI metrics.

## Slack retry lifecycle

A new run posts an in-progress message. A partial retry reuses Initialize's timestamp and replaces all previous result attachments before doing project work. Each retried job may send the same update, but only to the same message; full retries avoid this when Initialize has already run for the current attempt. Finalize updates that message with the actual results and attempt number. The first update occurs when a retried job starts executing, not while it is queued. Slack delivery remains best effort.

Initialize stores the run-bound message identity (repository, run ID, channel, timestamp) in the private `ci-slack-notification` artifact, with requested 30-day retention. It contains no credentials, is excluded from release evidence and temporary artifact cleanup, and is restored on a full retry when available. If absent or invalid, a new message is posted; a deleted or no-longer-editable message is replaced on a full retry. On ambiguous API errors, keep the original timestamp instead of posting a duplicate. Partial retries do not post replacement messages themselves. No additional job, Slack scope or caller changes are required.

## Validation and rollout

Start with WebConsole on `develop`, verify the badge branch, inspect `metrics.json` and confirm authenticated README rendering. Then validate a Dependabot or feature branch (metrics present, no badge links or updates), a Maven project, a failed test or scan, and the independent `main` directory. The cross-repository dashboard is intentionally deferred. The JSON snapshot provides its input without needing to redesign the pipeline.

### Publication traceability

`metrics.json` includes a `publication` object containing confirmed Docker and Helm registry references and digests, including existing SBOM associations and signature status where present. It is populated from the publication job output, validated against the repository, commit, version, run ID and attempt. `unknown` means no valid record was received; `not run` means the publication job was skipped (including blocked builds); `possibly partial` means some confirmed pushes may exist despite a failed/cancelled publication. The detailed `release-publication` report remains authoritative. No registry query is performed in Finalize and no additional credentials are required.
