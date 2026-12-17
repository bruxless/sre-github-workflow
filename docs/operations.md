# Operations and maintenance

[Back to README](../README.md) · [Configuration](configuration.md) · [Workflow reference](workflows.md)

## 1. Design conventions

- Keep consumers declarative: a small caller and one strict project YAML. No copy of the central orchestration in consumer projects.
- Use English names, comments, diagnostics and technical documentation. Runtime JavaScript uses ES modules; use Bash for straightforward CLI sequences and Python's standard library for optional JUnit parsing. Tests live under `test/unit/` and use Vitest. No new reporting service or cross-job reporting protocol.
- Technical IDs remain stable: lowercase hyphen-separated job IDs, underscore-separated configuration keys and inputs. Display names may include one icon. `$/` references keep internal reusable workflows and actions on the same revision as the orchestrator.
- Build once, validate the transferred outputs, then publish those outputs. A cache is not an artifact transport mechanism. Do not rely on a shared filesystem between jobs.
- Run all configured Hadolint and Trivy targets to collect findings; keep ordered Docker builds and registry publication fail-fast. Do not parallelize dependent Docker images. Helm packaging and lint also fail fast.
- Keep policy explicit: informational findings are not technical scanner failures. Do not disable blocking checks merely to make a run green.

| Icon | Meaning |
| --- | --- |
| ⚙️ | Configuration, preparation, initialization |
| 📥 / 📤 | Checkout, download / upload |
| ☕ / 🟢 | Java / Node.js setup |
| 💾 | Cache |
| 💽 / 🧹 | Disk diagnostics / cleanup |
| 🏷️ | Version and release preparation |
| 🔨 / 🧪 | Build / tests |
| 📦 | Installation, packaging, archiving |
| 🔍 / 🛡️ | Lint and validation / security |
| 📋 / 📊 | Metadata, SBOM / summaries |
| 🔐 / 🚀 | Authentication / publication |
| 💬 / 🏁 | Slack / finalization |
| ✅ / ❌ / ⚠️ / ⏭️ | Passed / failed / warning or cancellation / skipped |

## 2. Branch and version conventions

The example callers run on pushes to all branches. `main`, `release` and their slash descendants publish and create or update GitHub releases. `develop` and its slash descendants publish without creating GitHub releases; the project version is suffixed with `<run_id>-<run_number>`. Other branches build and scan only, including Docker export and quality analysis. The Sonar quality gate runs only on publishing branches when enabled. Tags do not qualify. `develop-feature` is not `develop/feature`.

For example, `1.2.7-SNAPSHOT` becomes `1.2.7-SNAPSHOT-49670193421-645` in a development build. The build modifies local manifests only. Maven versions are evaluated using `help:evaluate`, with ANSI escape sequences stripped; npm versions must match the runtime's numeric major.minor.patch and optional prerelease pattern, with a maximum length of 128 characters. Use Docker/Helm-compatible versions; tool-level constraints still apply. The actual checkout SHA is preserved even if the workspace's POM or package version changes.

## 3. Consumer build contracts

**Maven:** provide the POM and applicable profiles `ci`, `docker`, `helm`; the latter two generate distribution files at the configured paths. The framework does not inject project plugins or configure Surefire, Failsafe, JaCoCo or CycloneDX for the project. Build invokes the five lifecycle commands in the workflow reference; repeated phases can rerun plugins. Configure report and coverage generation in the project POM. An active dependency scan requires a fresh aggregate CycloneDX JSON at `target/bom.json`, with Maven package URLs and the effective project version. Reactor transfer includes repository files newer than the marker, not a fully reproducible copy of every external dependency.

**npm:** provide a root package.json and package-lock.json and nonempty `build`, `test:unit`, `test:integration`, `lint`, `cyclonedx` scripts, even when the SBOM operation is disabled. `npm ci` must succeed. Build must create `dist/`. Keep lint read-only; use `lint:fix` separately. Generate coverage for Sonar according to the project's configuration. Generate a flat CycloneDX JSON inventory with `--flatten-components` for npm vulnerability scanning. Quality reinstalls node dependencies with `CYPRESS_INSTALL_BINARY=0`; `node_modules` is never transferred. Use the already-built `dist/` in Dockerfiles. Instrument only the Cypress development mode if instrumentation is needed.

**Distribution:** Maven runs `process-resources` with `ci,docker` or `ci,helm` after restoring the workspace and reactor. npm copies templates from `source` to `destination`, replacing `@project.artifactId@`, `@project.name@`, `@project.version@`, `@project.description@` in UTF-8 text files, preserving binary files and file modes. Symlinks and overlapping source/destination directories are rejected. The generic renderer does not invent chart metadata or Dockerfile instructions. Set chart names and versions in the templates/POM; registry Helm push uses the packaged chart's metadata. A `none` strategy exists in the dispatcher for future builders, but cannot be selected in consumer YAML today.

Local Docker reference: `<namespace>/<name>:<project_version>`; remote reference: `<ecr_url>/<name>:<project_version>`. Helm push destination: `oci://<ecr_url>`. Ensure ECR repositories exist and chart package names are correct. A local intermediate image (`publish: false`) is linted and built but not individually exported/scanned/SBOMed/pushed. Its included layers are still part of the final image. A non-published Helm chart is still packaged, rendered, linted and scanned. The `docker_enabled`/`helm_enabled` flags depend on list length, not the number of publishable items.

## 4. Transfers, artifacts and retries

| Artifact | Produced by | Consumed by | Retention |
| --- | --- | --- | --- |
| `tmp-build` | Maven/npm Build | Builder Quality and distribution preparation | 1 day |
| `build-metadata` | Maven/npm Build | Publish, GitHub release | 7 days |
| `build-test-reports` | Maven/npm Build | Developer investigation | 7 days |
| `build-test-logs` | Maven Build on failure | Developer investigation | 7 days |
| `release-build-sbom` | Maven Build / npm Quality | GitHub release | 7 days |
| `release-build-quality` | Builder Quality | GitHub release | 7 days |
| `release-docker-lint` | Docker Build | GitHub release | 7 days |
| `tmp-docker-images` | Docker Build | Docker Quality, Publish | 1 day |
| `release-docker-quality` | Docker Quality | GitHub release | 7 days |
| `tmp-helm-charts` | Helm Build | Helm Quality, Publish | 1 day |
| `release-helm-quality` | Helm Quality | GitHub release | 7 days |
| `release-publication` | Publish | GitHub release, optional attestation | 7 days |

Report artifacts are conditional on file availability and settings. A failed job may leave only partial reports. Required transfers use `if-no-files-found: error`; optional report uploads ignore missing files. Uploads overwrite names on retry. Actual retention is subject to repository/platform limits.

`tmp-build` contains `workspace.tar` and `build-metadata.json`; Maven additionally transfers `reactor.tar`. The Maven workspace tar includes all POMs and target directories found outside `.git`; npm includes package manifests, dist, optional target/tests and coverage. Metadata contains `builder`, full `gitSha`, and `project` with `artifactId`, `name`, `version`, `description`. Downstream verification compares builder, version and actual checkout SHA. It is an identity check, not a signed attestation.

Docker uses a single `docker save | gzip -1` archive for publishable images, with upload compression level zero. Its manifest records `version`, `images[]` containing `name`, `local_ref`, `image_id`. Quality and Publish load and verify the image IDs before use, then delete the imported compressed archive from their own runner. Export avoids an uncompressed intermediate tar. Helm transfers packaged `.tgz` files in per-chart directories; one archive per chart is required. SHA256SUMS protects the chart transfer; registry digest and archive checksum are recorded after a confirmed push.

Finalize deletes temporary transfer artifacts after overall success. On failure or cancellation, it retains them if present for failed-job reruns until expiration. If artifacts have expired or a previous successful run removed them, rerun the entire pipeline. Do not mix artifacts from different framework revisions. Registry pushes are not atomic; a failure can leave some artifacts published. Check the actual remote registry before retrying. GitHub release retries update notes and clobber report assets with matching names; duplicate asset basenames are rejected.

## 5. Security controls and secrets

| Control | Scope | Default finding policy |
| --- | --- | --- |
| Sonar | Maven/npm source and configured coverage | Scan enabled; quality gate blocks publishing branches |
| ESLint | npm script | Script exit status blocks |
| Hadolint | Every configured Dockerfile | warning threshold blocks |
| Trivy builder SBOM | Maven/npm CycloneDX dependency inventory | HIGH/CRITICAL, unfixed included, informational |
| Trivy image | final images, OS and libraries, local Docker source | HIGH/CRITICAL, ignore unfixed, blocking |
| Helm lint | packaged charts | blocking |
| Trivy config | packaged charts, default configuration scope | HIGH/CRITICAL, informational |
| CycloneDX/Trivy (Syft complementary) | builder reports and final Docker images | enabled |

Trivy runs once per target and produces SARIF. Native code 10 is reserved for blocking findings; code 0 is success or informational findings. Other return codes, missing/invalid SARIF and inconsistencies between report and blocking policy are technical failures. Logs distinguish passed, non-blocking findings, blocked and execution errors. The final Node step returns a nonzero exit on blocked targets or execution errors. No second scan is used to print findings. Hadolint output is interpreted for readability but its own exit code controls failure; unreadable Hadolint summaries are warnings, not a new independent security gate.

SonarCloud preflight checks nonempty `SONAR_TOKEN`, organization, host and project key. It does not validate remote authorization. The Maven scanner plugin version is not pinned in the invocation; effective resolution may depend on the POM/repositories. Quality gate reads `target/sonar/report-task.txt` (Maven) or `.scannerwork/report-task.txt` (npm). The npm lint script controls its own output; `target/eslint_npm.sarif` is used if available. Build SBOM summaries use `target/bom.json`; report upload accepts `target/bom.*`. A missing optional summary does not establish that checks passed or that an SBOM exists.

Slack token is passed to Initialize and Finalize. Sonar token is passed to Builder Quality. AWS access key and secret are passed only to Publish; the AWS setup step runs only when a publishable registry artifact is requested. GitHub's built-in token is used for authorized GitHub operations. Release preparation uses a separate GitHub App installation token, with app ID variable and private key secret. Never store secrets in project YAML, Docker build args or reports; commands may be logged. Keep self-hosted runners trusted and isolated, and never give untrusted dependency-update jobs publication credentials.

## 6. Runner and cache operations

Initialize/Finalize are fixed to `ubuntu-26.04`; all other CI runners are resolved from `runners.default` and per-job overrides. Release has its own runner input. Require Linux tooling appropriate to the job: Bash, Node runtime, Git, Maven/JDK, Docker daemon, Helm, gh, AWS CLI and standard Unix utilities as applicable. Trivy installer supports Linux x64 and pins version 0.77.0 plus SHA-256 from the source action. Hadolint uses image `hadolint/hadolint:v2.14.0` and `/bin/hadolint`; Helm setup uses the version specified in each workflow. Pin/version claims here describe the archive, not external availability verification.

Maven caches `~/.m2/repository` with role-specific keys and POM hashes; the build marker captures new reactor files separately. npm setup-node caches package downloads; Build separately caches Cypress binary by platform/architecture and lockfile. Sonar cache is Maven Quality-specific in this revision. Trivy Build and Docker use separate run-specific cache keys with restore prefixes; Helm config scan does not restore a Trivy cache explicitly. Cache saves are conditional; a cache hit is not proof of fresh security data. Inspect the cache key and scanner database timestamps when comparing runs.

SDK cleanup is opt-in and GitHub-hosted only: removes Android and .NET directories. Docker-specific safeguards default on: prune builder cache, remove restored build files and Maven repository before export. They do not execute on self-hosted runners. Never run `docker system prune -a` as a general CI cleanup step; it may delete action or intermediate images. Disk diagnostics show df and Docker disk usage if available. Use a larger trusted runner when space remains insufficient.

## 7. Reading a failed run

1. Open the run Summary, identify the first failed mandatory job. Skipped downstream jobs are usually consequences, not independent failures.
2. Open that job's summary and the named failing step. Expand its target-specific log group. Check the actual CLI error/exit status rather than only the final Node wrapper.
3. Download available reports if details are missing. For Trivy, use the SARIF artifact and identify the actual package, installed/fixed version and containing archive. A fixed version reported by the scanner may belong to a different package variant; verify the upstream release before changing dependencies.
4. Check whether the failure is a policy finding, a technical scanner failure, missing configuration, or missing build output. Fix the underlying cause; do not lower severity thresholds as a first response.
5. Retry failed jobs only if the required transfer artifacts still exist. Review publication status before retrying a partial push.

Example SARIF inspection (no additional scan):

```bash
jq -r '.runs[].results[] | [.ruleId, .level, .message.text] | @tsv' trivy-docker-sdigateway-service.sarif
```

| Symptom | First checks |
| --- | --- |
| Configuration rejected | Correct config_file, active builder, exact key names and types; duplicate item names; inspect Initialize. |
| Sonar not authorized / organization not found | Caller secret forwarding, org/repository secret access, organization slug, project key and token permissions. Presence check is not remote authorization. |
| Maven profile ci missing | Check POM and effective profile. Warning alone does not establish the reason for a scanner authentication failure. |
| Trivy blocking findings | Read per-target findings and SARIF; compare DB timestamps, dependency versions and base image revisions with prior successful run. |
| Trivy technical error | Check stderr, DB download, timeout, report validity, disk space and tool architecture. |
| Docker FROM image missing | Declaration order, local namespace, generated Dockerfile references and shared version. |
| Docker import mismatch | Required archive/manifest and project version; full rerun if transfer is invalid. |
| Helm package/render failure | Generated Chart.yaml, dependency availability, default values, chart path. |
| No test summary | Check report paths and Python 3 availability. Missing reports are not zero failures. |
| Publish skipped | Branch family and upstream required job results; optional skipped branches are allowed only when disabled. |
| Partial publication | Inspect per-target confirmed pushes, check registry and retry safely; no rollback. |
| Slack warning | Bot token/scopes, channels, timestamp; notifications are non-blocking. |

JUnit summaries prefer Surefire/Failsafe over custom copies in the same parent directory; they count actual testcase nodes rather than aggregate suite totals and list up to 30 failure/error entries. npm reads `target/tests/**/junit*.xml`. ESLint prints up to 50 entries; full report is retained if produced. SBOM component counts are informational. Finalize reports job results and cleanup state, not a consolidated list of every vulnerability. Optional summaries generally do not replace tool exit status; initialization/finalization summary failures can still fail those jobs. A hard cancellation or runner loss can prevent finalization and notification entirely.

## 8. Releases and Dependabot

Release preparation is manually dispatched in the example callers. Default `dry_run: true` creates local commits/tag but does not push. Source and destination must be distinct valid branch refs. The GitHub App must have write access and branch/tag protection permissions. The release merges source into destination, resolves the release version, validates changelog, updates the README version marker if present, commits, creates an annotated tag, merges destination back and sets the next development version. Maven uses Versions and Release plugins; npm uses `npm version --no-git-tag-version --ignore-scripts` and derives the default next patch SNAPSHOT. The remote push is atomic across both branch refs and tag; registry publication later is not. Release preparation does not itself publish images, send CI release notifications or create a GitHub Release. App-triggered CI does that. Always inspect the dry-run outcome before enabling the push. Concurrent branch changes or protections may reject the push.

Keep `CHANGELOG.md` with a `## ... [version]` section matching the release version; the publish runtime extracts notes up to the next level-two heading. README version substitution looks for a line beginning `> version`. Release preparation and CI publication are separate operations and can fail independently.

Dependabot is native GitHub configuration in `.github/dependabot.yml`; there is no custom Dependabot workflow in this revision. Do not add a `groups` section without explicit agreement. Central configuration targets `v2`, examples target `develop` for version updates. Adjust ecosystem directories for actual tracked manifests/templates. Native Dependabot job labels cannot be renamed by editing its configuration. The release example uses `🏷️ Release`, and central release preparation uses `🏷️ Prepare Release`.

## 9. Maintaining the framework

| Location | Responsibility |
| --- | --- |
| `.github/workflows/` | Public callers, reusable jobs, release and validation orchestration |
| `ci/config/defaults.yaml` | Common policy defaults |
| `ci/schemas/ci-config.schema.json` | Strict shared configuration contract |
| `ci/builders/` | Builder defaults, schemas and Maven preparation adapter |
| `ci/src/builders.js`, `config.js`, `init.js` | Builder registry, merge/validation, branch decisions, initialization summary |
| `ci/src/runtime.js` | Distribution, quality, publication CLI dispatch |
| `ci/src/metadata.js`, `templates.js`, `npm.js` | Shared build identity, template renderer, npm version/metadata |
| `ci/src/trivy.js`, `reporting.js`, `test-summary.py` | Scanner result classification and existing-report summaries |
| `ci/src/finalize.js`, `slack.js` | Cleanup, global summary and notifications |
| `ci/src/release.sh`, `maven-version.sh` | Maven release and version helpers |
| `ci/actions/` | Shared disk, scanner installation and distribution preparation actions |
| `examples/` | Consumer examples, not full consumer repositories |
| `test/unit/` | Runtime and structural workflow tests |

To add a builder, register it explicitly, provide defaults and schema, implement Build and Quality workflows and an orchestrator using the existing graph, preserve the metadata/artifact contract, and choose a preparation strategy. Add static action wiring only when required. Go/Make/CMake are not implemented. Avoid creating a general workflow engine or duplicating the distribution jobs.

Local checks:

```bash
npm ci --prefix ci --omit=dev --ignore-scripts
npm ci --prefix test --ignore-scripts
npm run lint --prefix test
npm run coverage --prefix test
```

The framework workflow requires committed npm lockfiles and checks JavaScript, Python, workflow and Bash code. Coverage, CycloneDX inventories, Trivy SARIF and SVG badges are retained in the private run artifact. SonarCloud is opt-in. See [framework quality](framework-quality.md). The legacy `js-qa-ci-default.yml` remains outside the refactored build contract.


## Integrity, provenance and optional signing

All temporary build, Docker and Helm transfers contain `SHA256SUMS`. Verification rejects changed, extra or missing files before extraction, loading or publishing. Start a fresh full build after upgrading from an older revision; previously retained transfer artifacts lack this manifest. Checksums protect against accidental corruption, not an attacker who can replace both payload and checksum.

`release-publication` contains `publication.json` and `subjects.sha256`. The record associates the project Git SHA, version, run, local image ID, actual registry digest reported by push, and Docker Trivy SBOM SHA-256 (when SBOM or scan enabled). Helm records include the chart archive checksum and OCI digest. The file is retained for seven days and attached to releases. Partial publication records contain only confirmed pushes; registry publication is not atomic. No deployment tags or chart contents are changed.

Optional signing: supply `cosign_kms_key: awskms:///alias/ci-signing` (or an approved AWS KMS key URI). Provision an asymmetric signing key and appropriate KMS signing/public-key and ECR signature storage permissions first. Cosign signs the pushed image by digest with the AWS KMS key, without public transparency log upload. Signing failures fail Publish; an image may already exist in ECR. Test on a dedicated registry before enabling. No Kubernetes signature enforcement is introduced.

Optional GitHub attestation: enable the commented `attest` job in the consumer example; it runs only after successful registry publication. Grant `id-token: write` and `attestations: write` to that job. Private repositories require a supported GitHub plan (GitHub Enterprise Cloud); confirm availability first. It attests the registry digests and publication record through GitHub, without a second registry push. This optional job has its own outcome after the core CI finalizer; it is not included in the core Slack result. Do not equate an unsigned record with a verified signed attestation.

## Concurrency and validation repository

Non-publishing branches cancel superseded runs in the same workflow/branch. `develop`, `main`, `release` and their slash descendants are excluded and use run-specific concurrency groups. They are not serialized by this feature. Publishing can still overlap; do not reuse mutable release versions.

The separate validation repository archive contains small Maven and npm fixtures, ordered Docker builds, Helm charts, a failing test and Trivy exclusion scenarios. Import it into `bruxless/sre-github-workflow-validation`, configure its dedicated Slack channel, and run on `validation/**` branches only. These fixtures deliberately never publish or deploy. Real publication/signature/attestation checks require isolated ECR and suitable permissions.

Run `bash test/lint-workflows.sh` with actionlint and ShellCheck installed. The linter normalizes the GitHub `$/` references only in a disposable copy. The legacy QA workflow remains out of scope. Use the existing lockfiles with `npm ci`; regenerate them intentionally when updating dependencies.


### Pipeline performance

The Finalize job queries the current run attempt's jobs using the existing GitHub token (`actions: read` or greater). It reports elapsed time since the first observed non-skipped job started, cumulative observed job time, per-job status/duration and the ten slowest completed steps. Missing timestamps are shown as unavailable. Finalize and other unfinished jobs are partial; this is neither total queue time nor billing data. API or reporting errors are non-blocking. Reruns only show the jobs returned for the requested attempt, not a reconstruction of previous attempts.

See [CI versioning](versioning.md) for the release promotion procedure.

## Bounded network retries

Sonar API reads and updates to an existing Slack message retry at most once on selected transient connection errors or HTTP 408, 429, 500, 502, 503 and 504. A short Retry-After header is honored; waits longer than five seconds are not retried. GitHub badge GET requests retry once on HTTP 502/503/504 or a process timeout; rate limits and authorization errors are not retried. Each request retains its own timeout. Installation downloads for Trivy and actionlint have a connection timeout and bounded retry wait. These are not new retries around Maven tests, artifact publication, Git pushes, new Slack messages, metrics writes or vulnerability findings. Maven dependency scans already use a local SBOM, avoiding the previous extra Maven repository lookups.

### SonarCloud gate polling

The scanner remains unchanged. The gate polls the submitted compute-engine task, logs its state transitions and requests the gate by analysis ID. The default 10-minute deadline is configurable through `security.sonar.timeout` (1m–30m). A timeout, API failure, configuration error or compute failure blocks publication just as a rejected gate does. A timeout does not imply a failed quality condition.
