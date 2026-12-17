# Bruxless CI/CD

[![Framework CI](https://github.com/bruxless/sre-github-workflow/actions/workflows/tests.yml/badge.svg?branch=v2)](https://github.com/bruxless/sre-github-workflow/actions/workflows/tests.yml?query=branch%3Av2)

Reusable GitHub Actions workflows for Java/Maven and JavaScript/npm projects. Shared distribution, quality policies, publication and notifications are independent of the builder.

## Detailed documentation

- [Framework quality and stabilization](docs/framework-quality.md): self-checks, assurance, validation and release checklist.
- [SBOM vulnerability scanning](docs/sbom-scanning.md): build contracts, rollout and security policy.
- [Release evidence bundle](docs/release-evidence.md): optional release traceability archive with checksums.
- [Grafana Cloud CI dashboard](docs/grafana.md): optional metrics export, dashboard import and metric interpretation.
- [Private CI badges](docs/badges.md): optional SVG badges, metrics, workflow run summary, compact Slack summary and README integration.
- [Configuration and consumer reference](docs/configuration.md): every supported setting, caller interface and project example.
- [Build workflow reference](docs/workflows.md): job contracts, exact step order, commands, conditions and artifacts.
- [Operations and maintenance](docs/operations.md): conventions, security, diagnostics, releases and extension guidance.

## Quick start

1. Enable access to this repository's reusable workflows and actions from the consuming repository. The `$/` references keep shared actions and workflows at the same revision.
2. Copy `examples/patientmanager/.github/` (Maven) or `examples/webconsole/.github/` (npm) into the project's `.github/` directory. Adapt the configuration, image names, chart paths and Dependabot directories to the project.
3. Configure the common organization variables and the Slack token. Configure SonarCloud only when enabled and AWS only for publishable Docker/Helm artifacts. Grant `contents: write` and `actions: write` to the calling CI workflow. Use the `BRUXLESS_GH_APP_KEY` secret for release preparation. The GitHub App ID defaults to `287702` and can be overridden with the `github_app_id` input.
4. Run a feature-branch build first, then a publishing development build. Test the release workflow with `dry_run: true` before pushing release refs.

The examples reference the `v2` branch. Change the reference when deploying the framework to another branch. The required `config_file` must resolve to a file inside the checked-out project. Start a new run after a framework upgrade; artifacts from earlier runs may use a different contract.

## Architecture

```text
Initialize → Build & Test → Quality & Security
                              ├─ Docker Build & Test → Docker Quality & Security ─┐
                              └─ Helm Build & Test → Helm Quality & Security ─────┤
                                                                                   ↓
                                                                          Publish → Finalize
```

| Job | Responsibility |
| --- | --- |
| Initialize | Send the initial Slack notification, load and validate configuration, resolve runners and branch policy. |
| Builder Build | Resolve the version, compile, test and export the exact build outputs and metadata. |
| Builder Quality | Restore the outputs, run quality checks, generate security reports and builder-specific SBOMs. |
| Docker Build | Prepare resources, lint Dockerfiles, build in declaration order and export final images. |
| Docker Quality | Import and verify image IDs, generate SBOMs and run Trivy. |
| Helm Build | Prepare resources, package and render charts with default values. |
| Helm Quality | Lint and scan the packaged charts. |
| Publish | Verify and publish the existing outputs; attach metadata and reports to releases. |
| Finalize | Optionally report CI metrics on every ref and publish private SVG badges on exact main/develop branches; clean temporary artifacts after success, write the summary and notify Slack. |

Docker and Helm run in parallel after builder quality succeeds. Empty image or chart lists disable the corresponding branch. Publish requires all mandatory jobs and enabled distribution jobs to succeed. AWS credentials are restricted to Publish in the CI pipeline. Finalize runs independently of upstream results, subject to GitHub cancellation behavior. The historical JS QA workflow is separate.

### Builder behavior

Maven preserves the five explicit lifecycle steps: `compile`, `test`, `package -DskipTests`, `integration-test verify`, `install -DskipTests` (all with `-Pci`). Earlier phases may repeat; the exact plugin behavior depends on the POMs. The version resolver strips ANSI sequences and validates the result. Maven archives modified POMs, generated targets and reactor repository changes. Docker and Helm preparation run the `ci,docker` and `ci,helm` Maven profiles respectively.

NPM requires a root `package-lock.json` and scripts `build`, `test:unit`, `test:integration`, `lint`, and `cyclonedx`. Build uses `npm ci` and transfers `dist/`, exact package manifests, `target/tests/` and `coverage/` when present. Quality reinstalls dependencies without downloading Cypress (`CYPRESS_INSTALL_BINARY=0`), runs lint, SonarCloud, CycloneDX (if enabled) and Trivy. The Cypress binary is cached separately in Build. Keep lint read-only, use a separate `lint:fix`, and instrument Vite only for the Cypress development server, not production builds. Match coverage/report paths to the project Sonar configuration. Dockerfiles consume the prebuilt `dist/`, not `node_modules`.

## Configuration

Initialize recursively merges common defaults (`ci/config/defaults.yaml`), builder defaults (`ci/builders/<builder>/defaults.yaml`) and the project YAML. Arrays replace rather than merge. Per-image and per-chart defaults are applied; the effective configuration is validated with the common and selected builder schemas. Unknown keys and inactive builder sections are rejected. The caller selects the builder and its preparation mode; project YAML cannot override these fields.

| Setting | Meaning |
| --- | --- |
| `version` | Configuration schema version, currently 1. |
| `maven.java_version`, `maven.java_distribution`, `maven.pom_file` | Default 21, temurin, pom.xml. |
| `npm.node_version` | Default `"24"`. |
| `docker.source`, `docker.destination` | Template source and destination; default `docker`, `target/docker`. |
| `docker.defaults`, `docker.images` | Shared properties and ordered image declarations. Each image specifies `name`, `context`, `dockerfile`; optional `namespace` (bruxless), `publish` (true), `build_args`, `target`. |
| `helm.source`, `helm.destination` | Template source and destination; default `helm`, `target/helm`. |
| `helm.defaults`, `helm.charts` | Shared properties and ordered chart declarations (`name`, `path`, optional `publish`, default true). |
| `runners`, `cleanup`, `security` | Overrides for shared runner, disk and security policies. |

All project paths are relative to the workspace root, including Dockerfile paths (not relative to the Docker context). Declare local base images before images that use them. Images with `publish: false` are built and linted but not individually exported, scanned or published; their layers may be present in final images. For a single Helm chart at the source root, set the destination to its generated chart directory. The generic template renderer uses `@project.artifactId@`, `@project.name@`, `@project.version@`, and `@project.description@`. Use a root `.dockerignore` to restrict the Docker context. Never place secrets in YAML or build arguments.

### Runners and disk cleanup

Initialize and Finalize use fixed `ubuntu-26.04` runners. Other CI jobs inherit `runners.default` unless a non-null override is supplied. Initialize resolves inheritance before passing configuration to downstream jobs. A runner can be a non-empty label or an array of labels. Supported job keys: `build`, `quality`, `docker_build`, `docker_quality`, `helm_build`, `helm_quality`, `publish`.

```yaml
runners:
  default: ubuntu-26.04
  docker_quality: [self-hosted, linux, x64, docker]
cleanup:
  docker_quality: true
```

SDK cleanup is opt-in per job using the same keys. `docker_build_cache` and `docker_before_export` default to true; set them to false to disable the Docker-specific safeguards. Destructive SDK, global build-cache and Maven repository cleanup is restricted to GitHub-hosted runners. Self-hosted runners should be trusted, isolated, ephemeral Linux machines with the required toolchain and architecture. The Trivy installer currently requires Linux x64. Do not expose privileged runners to untrusted pull requests.

Build, Quality and Publish report disk usage initially and on failure; Docker jobs also report it after success. Helm jobs report it initially only if cleanup is requested, and on failure. Docker diagnostics are optional when the daemon is unavailable. Avoid `docker system prune -a`, which can delete tagged images needed by actions.

### Branch policy

| Branch family | Build and scan | Sonar gate (if enabled) | Registry publication | GitHub release | Development suffix |
| --- | --- | --- | --- | --- | --- |
| main or release | Yes | Yes | Yes | Yes | No |
| develop | Yes | Yes | Yes | No | Yes |
| Other branches | Yes | No | No | No | No |

Family names match exactly or with a slash descendant. Tags are not publishing branches. Develop versions append the run ID and run number; source manifests are changed only in the build workspace.

## Security policies

| Control | Default behavior |
| --- | --- |
| SonarCloud | Scan enabled; quality gate blocks publishing branches. |
| Hadolint | Blocking at warning and above. |
| Builder Trivy | HIGH/CRITICAL, including unfixed; findings informational. |
| Docker Trivy | HIGH/CRITICAL, ignoring unfixed; findings blocking. |
| Helm lint | Blocking. |
| Helm Trivy | HIGH/CRITICAL misconfigurations, informational; default chart values only. |
| SBOM | Builder and Docker enabled. |

SonarCloud quality gate polling defaults to 10 minutes, including compute-engine queue time.
Override it per project with `security.sonar.timeout: 15m` (1m–30m). A timeout or API
error still blocks publication, but is reported separately from rejected quality conditions.

The severity filter is independently configurable for builder, Docker and Helm scans; all default to `HIGH,CRITICAL`. Scanner execution failures remain blocking. Trivy logs and GitHub job summaries identify every scanned target, its findings (severity, identifier, package, installed and fixed versions when available, and location), and its outcome. SARIF artifacts are unchanged. Blocking findings use a dedicated Trivy exit code (10); execution errors and invalid or missing reports fail the job separately. Override `security.sonar`, `security.hadolint`, `security.trivy.build`, `security.trivy.docker`, `security.trivy.helm`, `security.sbom.build`, and `security.sbom.docker` in project YAML. Maven, npm and Docker vulnerability scans use CycloneDX SBOMs exclusively. Enabled scans require a valid SBOM and retain the scanned inventory regardless of the optional SBOM setting. Syft is retained as complementary Docker evidence when enabled; Helm misconfiguration checks are unchanged. Trivy is installed from a pinned release with SHA-256 verification; Hadolint explicitly invokes `/bin/hadolint`.

```yaml
security:
  trivy:
    build:
      severity: HIGH,CRITICAL
      fail_on_vulnerability: true
    helm:
      fail_on_misconfiguration: true
```

## Artifacts and metadata

| Artifact | Retention | Content |
| --- | --- | --- |
| `tmp-build` | 1 day | `SHA256SUMS`, `workspace.tar`, `build-metadata.json`, optional builder-specific files such as `reactor.tar`. |
| `tmp-docker-images` | 1 day | Compressed final images, image identity manifest, SHA256SUMS and optional ignore file. |
| `tmp-helm-charts` | 1 day | Packaged charts, SHA256SUMS and optional ignore file. |
| `release-publication` | 7 days | Confirmed registry digests, SBOM hashes and publication subjects. |
| `build-metadata` | 7 days | Retained source and project identity. |
| `build-test-reports`, `build-test-logs` | 7 days | Available test reports and logs. |
| `release-build-sbom`, `release-build-quality`, `release-docker-lint`, `release-docker-quality`, `release-helm-quality` | 7 days | Available SBOMs and quality reports, also attached to GitHub releases. |

Every builder publishes `project_version` and the shared metadata contract:

```json
{
  "builder": "npm",
  "gitSha": "0123456789abcdef0123456789abcdef01234567",
  "project": {
    "artifactId": "example",
    "name": "Example",
    "version": "1.0.0",
    "description": "Example application"
  }
}
```

`gitSha` identifies the actual checked-out commit (`git rev-parse HEAD`, including PR merge commits) before CI version substitutions. Downstream jobs verify the builder, version and Git revision before using transferred outputs. Publish verifies the retained metadata and downloads `release-*` reports in a single step, preserving separate artifact directories. Docker Quality and Publish independently load the same archive and verify image IDs; publication never rebuilds an image. Registry pushes across several repositories are not atomic.

Finalize deletes temporary artifacts only after success; deletion failures warn without changing the CI result. Failed and cancelled runs retain artifacts until their one-day expiration. Use a full rerun after cleanup or expiration. Uploads overwrite artifacts with the same name on reruns. Release attachments and retained metadata survive temporary artifact cleanup.

Caches are accelerators, not build output transport. Maven retains role-specific cache keys and transfers reactor dependencies explicitly. Sonar and Trivy have their own caches; Trivy uses run-specific keys with restore prefixes. The Docker build cache is local to the job.

### Notifications

Slack starts before checkout and configuration validation. Finalize cleans artifacts and writes the summary before sending notifications; the CI update is last. Slack errors warn and do not fail the run. Release success, failure and cancellation notifications are retained. A missing initial timestamp causes a new final message to be posted. Forced cancellation or runner loss may prevent finalization entirely. The CI message lists only failed/cancelled jobs, with the full table in the GitHub summary.

## Release workflow

The Maven and npm release workflows prepare source and destination branches (defaults `develop` and `main`), validate the changelog, update project versions, create an annotated tag, merge back to the source and set its next development version. A single atomic Git push updates both branches and the tag. Dry runs prepare local changes without pushing. The GitHub App needs contents write permission and permission to update protected branches and tags. Release preparation does not publish to registries or create GitHub Releases directly; App-triggered CI runs perform publication. The release runner is a separate optional input, default `ubuntu-26.04`.

## Adding a builder

Maven and npm are implemented; Go, Make and CMake are extension targets.

1. Register the identifier, display label and preparation strategy in `ci/src/builders.js` and add defaults and schema under `ci/builders/<builder>/`.
2. Add a CI orchestrator plus builder Build and Quality workflows using the existing nine-job dependency graph. Use `<builder>-build` and `<builder>-quality` IDs so Slack labels are derived automatically. GitHub requires static reusable workflow references.
3. Implement the shared artifact/metadata contract, using `ci/src/metadata.js`. Export files relative to the project root and publish security reports with `release-*` names. Apply ecosystem-appropriate security tooling.
4. Choose `templates` for generic substitution, `none` for ready-to-use distribution files, or a specific preparation adapter (Maven is the existing example). `ci/actions/prepare-distribution/action.yml` owns distribution restoration and dispatch. A new strategy needs static action wiring there, not in each distribution workflow.
5. Add an example and tests. Do not duplicate consuming repositories in fixtures; create minimal temporary files in tests.

## Tests

```bash
npm ci --prefix ci --omit=dev --ignore-scripts
npm ci --prefix test --ignore-scripts
npm run lint --prefix test
npm run coverage --prefix test
```

`test/unit/` contains Vitest tests for configuration, builders, metadata, templates, release, Slack, finalization and workflow structure. The test workflow also runs actionlint, ShellCheck and Bash syntax checks. Structural checks cover job graphs, action/workflow interfaces, common action versions, example callers, unused inputs and prohibited status functions in reusable workflow inputs. These checks do not replace GitHub's server-side validation or live builds. Committed lockfiles are required. The test job also runs Ruff, Python coverage, CycloneDX/Trivy and optional SonarCloud; see [framework quality](docs/framework-quality.md). Review external action/tool versions before rollout.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Initialize fails | Config path, required properties, duplicate names, effective schema. |
| Docker base image missing | Declaration order, prepared FROM references and version. |
| Trivy disk full | Docker Quality disk usage; enable targeted cleanup or select a larger runner. |
| Sonar reports missing | Test/coverage paths, transferred outputs and reactor dependencies. |
| Publish skipped | Branch policy and all required job results. |
| Artifact missing on retry | Expiration or success cleanup; rerun the entire pipeline. |
| Release push rejected | App permissions, branch/tag protections, concurrent ref updates. |
| Slack update fails | Bot scopes, channel access and initial timestamp. |

Dependabot examples target `develop` for version updates without grouping updates. Place the file on the default branch and adjust Docker directories to tracked templates. Security updates target the default branch. Dependabot builds have restricted permissions and secrets; do not grant publication credentials to dependency-update jobs.

## Reading CI failures

All maintained workflows use named steps with consistent icons. Docker/Helm tool
output is grouped by target, and security findings identify the image, chart or
Dockerfile. Hadolint reports all configured Dockerfiles before failing; Trivy
retains its native blocking policy and scans each target once. Docker builds and
registry pushes remain sequential and stop on failure. Publication summaries
list confirmed pushes and targets not attempted; publication is not atomic.

Each job writes its own concise summary. Initialization lists effective runners,
branch rules and security policies. SonarCloud checks for missing configuration
without exposing the token or making an extra request; scanner and quality gate
outcomes are reported separately (the gate status is shown when the action supplies
it). The final summary links to the run and reports actual job and cleanup status;
it does not transport detailed findings between jobs.

Optional summaries read existing SARIF, CycloneDX JSON and JUnit XML reports.
The JUnit reader uses Python 3's standard library when available: Maven's
Surefire/Failsafe reports (or custom `test-reports/TEST-*.xml`), and npm's
`target/tests/**/junit*.xml`. Maven badge metrics snapshot each test phase before
subsequent lifecycle commands can alter reports. Shared Maven report directories
use class-name conventions (`*Test` / `*IT`) and native reports take precedence
per file. New coverage is `N/A` only when Sonar explicitly reports no coverable
new lines and no new coverage value. Missing or unreadable reports are not interpreted as
successful tests, and reporting does not replace the exit status of the tools.
Release summaries distinguish a dry run from confirmed remote pushes.


## Integrity and workflow validation

Transfers now include SHA-256 manifests checked before use. Publication records link actual registry digests to the verified image IDs and SBOM hashes. Optional KMS signing and GitHub attestations are documented in [Operations](docs/operations.md#integrity-provenance-and-optional-signing); ordinary deployments do not change. Superseded runs are cancelled only on non-publishing branches. The framework test workflow includes actionlint and ShellCheck. A separate disposable validation repository is provided for end-to-end testing. Runtime and test lockfiles are committed; the test workflow uses `npm ci`.

## CI performance, publication traceability and versioning

- Finalize includes current-attempt job durations and the ten slowest completed steps. The snapshot is partial while Finalize is running, and is not a billing report.
- Confirmed registry digests are shown in the final summary and the private badge `metrics.json` publication object. The existing `release-publication` artifact remains the detailed provenance record. Missing or stale records are marked unknown; partial pushes are not rolled back.
- Central CI validation includes Python collector regression tests and an isolated local Git release test in addition to the existing Vitest and workflow checks.
- See [CI versioning and promotion](docs/versioning.md) for the version baseline and dry-run release script. No release or remote reference is changed by installing this archive.

## Optional Grafana Cloud CI metrics

Import the versioned [dashboard JSON](grafana/bruxless-ci-overview.json) into your existing Grafana Cloud Prometheus data source. See [Grafana Cloud dashboard](docs/grafana.md) for setup, usage and caveats.

Set in `.github/ci-config.yaml` (disabled by default):

```yaml
metrics:
  influxdb:
    enabled: true
    branches: [main, develop]
    timeout: 5s
```

Branch names are exact matches; the timeout accepts 1–30 seconds. Set the organization or repository Actions variables `INFLUXDB_URL` (HTTPS metrics endpoint, ideally including `/api/v1/push/influx/write`) and `INFLUXDB_INSTANCE_ID` (numeric Metrics instance ID). Add the Actions secret `INFLUXDB_TOKEN` with a Grafana Cloud access policy token scoped to metrics write on the intended stack. The central workflow reads the two GitHub variables automatically unless explicitly overridden. Existing callers can keep the following configuration (only the secret mapping is needed when using the variables directly):

```yaml
with:
  influxdb_url: ${{ vars.INFLUXDB_URL }}
  influxdb_instance_id: ${{ vars.INFLUXDB_INSTANCE_ID }}
secrets:
  INFLUXDB_TOKEN: ${{ secrets.INFLUXDB_TOKEN }}
```

Merge these keys into the existing `with` and `secrets` mappings, not separate mappings. The workflow sends one authenticated line-protocol POST during Finalize, with no retry and no redirection. Missing credentials or an export failure produce a warning, not a build failure. No token is written to badges or summaries. The export is independent of badge publishing. Metrics cover CI status, current run ID and run number, available timing, test totals, Sonar metrics and successful Trivy scans; missing observations are omitted. `bruxless_ci_build_success`, `bruxless_ci_sonar_coverage` and `bruxless_ci_tests_passed` are example Prometheus series. Labels are limited to repository, branch, builder and bounded job/test/scan labels; commit SHA, version and run ID are not labels. Timing is sampled during Finalize, not the final billed duration. The endpoint must be trusted by the organization administrator.

Deploy the central workflow on `v2` before updating callers. Pushes to the central repository do not themselves trigger builds in consuming repositories. To troubleshoot triggering, add `workflow_dispatch:` alongside `push:` in the caller on its default branch and run the workflow manually on the intended branch.
