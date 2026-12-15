# Maven CI

Copy `.github/workflows/` and `ci/` into the new branch of `bruxless/sre-github-workflow`. Enable access to reusable workflows and actions from the caller repositories. The workflows use GitHub.com's `$/` self-repository action syntax to keep the runtime at the same revision as the workflow.

Copy the contents of `examples/patientmanager/.github/` into the project's `.github/` directory, preserving the directory structure. This includes the build and release workflows, CI configuration and Dependabot configuration. The caller must explicitly set `config_file` to a path relative to the checked-out project root (for example `.github/ci-config.yaml`) or an absolute path on the runner inside that workspace. Missing, empty or invalid paths fail initialization. The example caller references the `v2` branch. Change this reference to `main` after merging. Configure existing Slack, Sonar and AWS secrets. The caller must grant `contents: write` and `actions: write`.

## Execution

`initialize → maven-build → maven-quality → [docker-build → docker-quality, helm-build → helm-quality] → publish → finalize`.

Docker images are built in declaration order on one runner. Only images with `publish: true` are scanned, get an SBOM, and are exported on every branch for quality checks and optional publication. Helm charts are prepared once and packaged in declaration order on every branch. The build renders each package with default values; Helm Quality lints and scans the same packages for misconfigurations. No live Kubernetes cluster is required. The publish job alone receives AWS credentials. Docker archives are compressed once and local image IDs are checked before push. Registry publication across multiple repositories is not atomic.

The project configuration overrides `ci/config/defaults.yaml` recursively; arrays replace defaults. Docker, Helm and Maven paths are relative to the project root. Omit Docker or Helm sections to skip those jobs. Keep images in dependency order. The Maven build exposes five separate steps: compile, unit tests, package, integration tests and install. The Maven transfer includes generated targets, modified POMs and repository files created or updated during the build; verify this scope against your POMs on the pilot project. Maven cache keys are role-specific; caches are not the required artifact transport.

Branch families `main`, `release` and `develop` (including slash descendants) allow publication and the Sonar quality gate. Only main and release create releases. Develop appends the run ID and number to the Maven version. Other branches build and scan but do not publish.

Reports and SBOMs are retained for seven days. Temporary artifacts have one-day fallback retention and are removed by finalize after successful runs. Failed or cancelled runs retain transfer artifacts until expiration so failed jobs can be retried. A full workflow rerun is needed after cleanup or expiration. Releases retain their attached reports. Cleanup is best effort on cancellation. Maven SBOM policy controls report upload, not the Maven plugin itself.

## Tests

Run `npm install --prefix ci --omit=dev`, `npm install --prefix test`, then `npm test --prefix test`. All test sources and test-only dependencies are under `test/`. The test workflow runs Vitest. JavaScript syntax, YAML structure and local workflow references were checked; full GitHub Actions execution, external action compatibility, Maven profiles, ECR and Slack still require a pilot run. Dependency lockfile generation requires npm registry access and is not included in this draft; generate and commit it before production use, then replace npm install with npm ci. Tool/action versions should be verified and pinned before production use.

## Release workflow

Use `examples/patientmanager/.github/workflows/release.yml` as the project's `.github/workflows/release.yml`. Set the repository or organization variable `BRUXLESS_GH_APP_ID` and secret `BRUXLESS_GH_APP_KEY`. The GitHub App needs repository contents write permission and must be allowed to update the protected branches and tags. Dispatch the workflow manually or through the workflow dispatch API. It reads Maven settings from `config_file` on the source branch. Both branches and the annotated release tag are prepared locally before a single atomic push; dry runs never push. A failed merge, version change, changelog check or rejected push prevents any remote ref update. GitHub Actions triggered by the App pushes perform the usual builds and publication; this release workflow does not publish to ECR or create GitHub Releases directly. The release preparation uses a short Bash script for Git and Maven commands, and reuses the JavaScript configuration loader.

## Repository layout

```text
.github/workflows/       Reusable jobs, CI entry point, release and test workflows
ci/action.yml            Exposes the shared runtime directory
ci/actions/disk/         Targeted runner cleanup and disk diagnostics
ci/config/defaults.yaml  Central configuration and security policy
ci/schemas/              Common configuration schema
ci/builders/             Builder-specific defaults, schemas and preparation adapters
ci/src/                  Configuration, builder registry, CLI orchestration and release preparation
test/unit/               Vitest tests
examples/patientmanager/ Example caller workflows and project configuration
```

## Job responsibilities

| Job | Inputs and work | Outputs |
| --- | --- | --- |
| initialize | Project YAML, defaults, branch rules; initial Slack message | Normalized configuration, flags, build number, Slack timestamp |
| maven-build | Maven cache, version override, compile, integration tests, install | Modified POMs, targets, reactor repository changes, reports and SBOM |
| maven-quality | Restore Maven outputs, SonarCloud and Trivy | Maven security report |
| docker-build | Restore Maven outputs, Docker Prepare, lint, ordered builds | Final image archive and identity manifest on every branch; Hadolint reports |
| docker-quality | Import and verify final images, SBOM, Trivy | Docker security reports |
| helm-build | Restore Maven outputs, Helm Prepare, package and render | Packaged charts on every branch |
| helm-quality | Lint packaged charts and scan with Trivy | Helm misconfiguration reports |
| publish | Import validated deliverables, authenticate to AWS, push images and charts | Registry artifacts and GitHub release assets |
| finalize | Upstream job results | GitHub summary, Slack updates, temporary artifact deletion |

Optional Docker and Helm jobs are skipped for empty lists. Publish accepts an optional skipped job only when the corresponding feature is disabled. A failure in a required job prevents publication. Finalize runs independently of the upstream result, subject to GitHub cancellation behavior.

## Project configuration reference

`security.trivy.helm` controls Helm misconfiguration scanning. The default scans HIGH and CRITICAL findings with a seven-minute timeout per chart and reports them without blocking publication. Set `fail_on_misconfiguration: true` to block on findings. Scanner errors and Helm lint failures still fail the job. Default chart values are used; environment-specific overrides are not covered.

The caller's `config_file` is required. Paths for Maven, Docker and Helm are interpreted relative to the project root. Dockerfile paths are not relative to the Docker context. Project overrides recursively merge objects; arrays replace entire arrays. Per-image and per-chart defaults are then applied, followed by schema validation.

| Setting | Meaning |
| --- | --- |
| `version` | Configuration schema version (1) |
| `maven.java_version` | JDK version, default 21 |
| `maven.java_distribution` | JDK distribution, default temurin |
| `maven.pom_file` | Maven entry POM, default pom.xml |
| `docker.defaults` | Shared image properties |
| `docker.images[].name` | Local image name and ECR repository name |
| `docker.images[].context` | Docker build context |
| `docker.images[].dockerfile` | Generated Dockerfile path |
| `docker.images[].namespace` | Local image namespace, default bruxless |
| `docker.images[].publish` | Include in SBOM, scan, export and publication, default true |
| `docker.images[].build_args` | Non-secret Docker build arguments |
| `docker.images[].target` | Optional Docker build stage |
| `helm.charts[].name` | Unique chart configuration name |
| `helm.charts[].path` | Generated chart directory |
| `helm.charts[].publish` | Publish the packaged chart, default true |
| `security` | Overrides for the central security policy |

For example, to make Maven vulnerabilities blocking and include unfixed Docker vulnerabilities:

```yaml
security:
  trivy:
    build:
      severity: HIGH,CRITICAL
      fail_on_vulnerability: true
    docker:
      ignore_unfixed: false
```

Never put credentials in the project YAML or Docker build arguments. Use GitHub secrets for credentials. Keep intermediate images before any Dockerfile that references them. A `publish: false` image is still built and linted; it is not scanned separately. Its layers can still be included in a scanned final image.

## Branch behavior

| Branch family | Build and scans | Sonar gate (if enabled) | Registry publication | GitHub release | Development version suffix |
| --- | --- | --- | --- | --- | --- |
| main or release | Yes | Yes | Yes | Yes | No |
| develop | Yes | Yes | Yes | No | Yes |
| Other branches | Yes | No | No | No | No |

Branch families match the exact name or a slash-prefixed descendant. Tags are not publishing branches.

## Caches and artifacts

Caches accelerate subsequent jobs and runs; they are not a reliable mechanism for transporting build outputs. Maven cache keys are computed before changing the project version, with separate job roles to reduce parallel write conflicts. SonarCloud has its own cache. Trivy uses run-specific keys with fallback prefixes and updates its databases normally. Docker build cache is local to the job and is pruned before export by default. Do not use `docker system prune -a`: GitHub Actions may have already created tagged images needed by later steps.

Temporary artifacts (`tmp-build`, `tmp-docker-images`, `tmp-helm-charts`) expire after one day if final cleanup cannot run. Finalize deletes them only after a successful run. Failed or cancelled runs retain them for up to one day from upload. Upload steps replace artifacts with the same name when jobs are rerun. Retained reports use seven days. Release assets remain attached to the GitHub release. After temporary artifacts are deleted, rerun the entire workflow instead of only a downstream job.

Docker export uses a single gzip-compressed archive for the publishable images. The Docker Quality and Publish jobs both verify local image IDs against the exported manifest. Both consume the same artifact independently; Docker Quality runs even on non-publishing branches. Image IDs identify local image contents; they are not the remote registry manifest digest. Registry pushes across several repositories cannot be rolled back atomically.

## Release procedure

1. Dispatch the caller release workflow with `dry_run: true` and inspect the summary.
2. Confirm the selected source and destination branches and the intended versions.
3. Dispatch again with `dry_run: false` to perform the atomic Git push.
4. Check the CI runs triggered by the GitHub App for both branches.

The release workflow verifies the changelog and creates an annotated tag. It updates the destination version, merges the destination back into the source, then updates the next development version. An empty version input delegates version selection to Maven. It does not publish containers or charts itself. A dry run prepares local commits and tags but does not push them.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Initialization fails | Caller config path, required properties, duplicate names, effective schema |
| Docker cannot find a local base image | Image declaration order, generated FROM reference and Maven version |
| Trivy reports no space left | Disk diagnostics in Docker Quality; image and vulnerability database sizes |
| Sonar cannot find classes | Transferred target directories and reactor dependencies |
| Publish is skipped | Branch policy and upstream job results |
| Artifact missing on a retry | Temporary artifacts may have expired or been deleted after success; rerun the full workflow |
| Release push rejected | App permissions, branch/tag protection and concurrent branch changes |
| Slack update fails | Bot scopes, channel access and initial message timestamp |

## Validation before rollout

Use a feature branch of one pilot microservice first, followed by a publishing development branch. Verify the generated Dockerfiles, Helm chart versions, artifact sizes, image identity check, ECR destinations, Slack notifications and cleanup. Test the release workflow with a dry run before permitting a real push. Generate and commit the dependency lockfiles and run the complete Vitest suite. The repository has not yet been validated against the actual Maven POMs or live GitHub/AWS/Slack services.

### Trivy and Hadolint installation

Both scanning jobs use `ci/actions/setup-trivy`, which downloads the pinned Linux x64 release directly from GitHub and checks its SHA-256 against the official release asset digest. Update the version and checksum together. Vulnerability database cache handling remains unchanged. Hadolint is invoked explicitly as `/bin/hadolint` because its container image defines a default CMD rather than an ENTRYPOINT.

The Maven build deliberately exposes five separate steps (`compile`, `test`, `package -DskipTests`, `integration-test verify`, and `install -DskipTests`) for visibility in GitHub Actions. Maven lifecycle phases are cumulative: earlier phases, packaging and some tests may run repeatedly. The integration test step includes `verify` to evaluate Failsafe results. The exact behavior depends on the project POMs. A single `mvn install -Pci` is a possible future optimization.

### Slack notifications

The initial Slack message is the first initialization step, before checkout and configuration validation. A failed initial notification does not block the build. Finalize performs artifact cleanup and writes the summary before notifying Slack; the CI message is updated last, after the release notification when applicable. Explicit cancellation status is passed to finalize. Cancellation notifications are best effort: GitHub may terminate or prevent finalization during forced cancellation. If no initial timestamp is available, finalize posts a new CI message.

The CI channel receives one compact message per run, updated when the build ends. A blue attachment indicates a running build, green indicates success, red indicates failure and amber indicates cancellation. The message includes the repository, branch, version when available, and a link to the run. Only failed or cancelled jobs are listed; the full job table remains in the GitHub Actions summary. The release channel receives a separate notification when release publication is enabled.

## Optional runner cleanup

Hosted runners are disposable. Removing preinstalled SDKs can be expensive, so it is disabled by default for every job. Disk diagnostics remain enabled independently of cleanup.

Override only the required settings in the project configuration:

```yaml
cleanup:
  docker_build: true       # Remove unused SDKs before building Docker images.
  publish: true            # Remove unused SDKs before loading Docker images.
```

| Setting | Default | Effect |
| --- | --- | --- |
| `build` | false | Remove unused SDKs at the start of Build. |
| `quality` | false | Remove unused SDKs at the start of Quality. |
| `docker_build` | false | Remove unused SDKs at the start of Docker Build. |
| `docker_quality` | false | Remove unused SDKs at the start of Docker Quality. |
| `helm_build` | false | Remove unused SDKs at the start of Helm Build. |
| `helm_quality` | false | Remove unused SDKs at the start of Helm Quality. |
| `publish` | false | Remove unused SDKs at the start of Publish. |
| `docker_build_cache` | true | Prune unused Docker build cache before export. |
| `docker_before_export` | true | Remove local Maven cache and downloaded Maven artifacts before exporting images. |

The two Docker-specific safeguards can also be disabled if disk measurements show sufficient free space. These flags do not change cache restoration or saving, artifact retention, or final artifact cleanup. Do not enable SDK cleanup if the project needs the removed tools.

### Job display names

The main workflow uses a consistent phase-based icon convention: ⚙️ Initialize, 🔨 Build & Test, 🛡️ Quality & Security, 🚀 Publish Artifacts, and 🏁 Finalize. Release and workflow tests use 🏷️ and 🧪 respectively. Reusable workflows use short inner job names; GitHub may display both names together. Technical job IDs remain stable for dependencies and outputs. Slack failure details and the GitHub step summary use the same display labels. When changing a label, update the main workflow and `ci/src/slack.js` together.

## Dependabot example

The example mirrors the actual project layout:

```text
examples/patientmanager/
└── .github/
    ├── ci-config.yaml
    ├── dependabot.yml
    └── workflows/
        ├── build.yml
        └── release.yml
```

Dependabot schedules Maven, Docker and GitHub Actions version updates on Sunday, targeting `develop`. Related Maven minor and patch updates are grouped; major updates remain separate. The configuration must be present on the repository's default branch. Security updates target the default branch rather than the configured version-update branch.

Adjust the Docker directory to match tracked Dockerfile templates; generated `target/` paths are not suitable. Maven placeholders and indirect Docker image references may not be resolved by Dependabot. Create the configured labels if they are missing. Dependabot-triggered workflows have restricted token permissions and do not receive ordinary Actions secrets; review the CI requirements before enabling automated builds. Do not grant publication credentials to dependency-update jobs.

## Runner selection

The initialize and finalize jobs always run on `ubuntu-26.04`, including when initialization fails. All other CI jobs inherit `runners.default` unless a non-null job override is supplied. Runner selections accept a non-empty label or an array of labels (all labels must match). For example:

```yaml
runners:
  default: ubuntu-26.04
  docker_build: bruxless-linux-large
  docker_quality: [self-hosted, linux, x64, docker]
```

Available job keys are `build`, `quality`, `docker_build`, `docker_quality`, `helm_build`, `helm_quality`, and `publish`. The release workflow accepts a separate optional string input `runner` (default `ubuntu-26.04`); the example uses the repository or organization variable `CI_RELEASE_RUNNER`. The central workflow tests retain their fixed runner.

Use compatible Linux runners with the required tools, architecture and Docker support. Self-hosted runners should be trusted, isolated and ephemeral; do not expose persistent or privileged runners to untrusted pull requests. SDK removal, global Docker build-cache pruning and pre-export Maven cache deletion are restricted to GitHub-hosted runners, regardless of cleanup flags. Project-specific temporary file handling is unchanged.

### CI robustness and workflow validation

Slack start and final notifications are best effort: Slack API or network failures do not change the CI result. Release failure and cancellation notifications are retained. The final CI notification remains last. Artifact cleanup and summary errors remain visible as finalization failures. Docker disk diagnostics run when the CLI is available and never fail a job merely because the daemon is unavailable. Maven version extraction is shared by the build and release scripts, strips ANSI color sequences and rejects malformed output.

The Vitest suite now checks finalization and Slack error handling, release preparation in temporary local Git repositories with a mocked Maven executable, and workflow YAML, local reusable workflow interfaces, dependency graphs, common action version consistency, example callers and display labels. The test workflow also checks Bash syntax and runs when examples change. These structural checks do not replace GitHub's server-side workflow validation or live integration tests. Shared action versions are aligned to versions already present in this repository; external availability is not verified by these tests.

## JavaScript web CI

Use `js-web-ci-default.yml` with the same required `config_file` input as the Maven CI. See `examples/webconsole/.github/` for the caller, release workflow, configuration and Dependabot example. Old web-specific inputs (`node_version`, Trivy severity inputs and `chart_museum_url`) are replaced by the shared YAML configuration.

The web orchestrator selects the npm builder automatically. Its nine jobs use the same publication, Slack, cleanup and security mechanisms as Java. NPM Build installs dependencies, builds `dist/`, runs unit and integration tests and archives the exact package manifests, `dist/`, `target/tests/` and `coverage/` (when present). NPM Quality restores these outputs, reinstalls dependencies using the npm cache, runs lint, SonarCloud, CycloneDX and Trivy. Required npm scripts are `build`, `test:unit`, `test:integration`, `lint`, and `cyclonedx`. The CycloneDX execution can be disabled by the shared SBOM policy. A root `package-lock.json` is required. Development versions append the run ID and run number using `npm version` without Git commits or tags.

`npm.node_version` defaults to `"24"`. `runners.build`, `runners.quality`, `cleanup.build` and `cleanup.quality` follow the same rules as Maven. `security.trivy.build` and `security.sbom.build` apply to every builder. The Sonar scanner uses `.scannerwork/report-task.txt` by default; project-specific coverage paths remain in the project's Sonar configuration.

Docker and Helm use the shared jobs. For npm projects, `docker.source` and `docker.destination` default to `docker` and `target/docker`; `helm.source` and `helm.destination` default to `helm` and `target/helm`. Set the Helm destination to the chart directory if the source contains a single chart at its root (as in the webconsole example). The common template renderer substitutes `@project.artifactId@`, `@project.name@`, `@project.version@`, and `@project.description@` from the transferred build metadata. Dockerfiles must consume the prebuilt `dist/`; the build does not transfer `node_modules`. Ensure coverage and test report paths match the npm scripts and Sonar configuration. NPM quality reports are retained for seven days and attached to releases. The historical JS QA workflow is unchanged.

### Web application build and coverage

The npm build caches the Cypress binary separately from the npm package cache. The npm quality job uses `CYPRESS_INSTALL_BINARY=0` because it does not run browser tests. Web projects should keep `lint` read-only and use a separate `lint:fix` script for local fixes. Enable Vite Istanbul instrumentation only for the Cypress development server (for example `vite dev --mode cypress`); Vitest uses its own coverage provider. Keep `dist/` free of coverage instrumentation. The WebConsole Docker context is the project root and its root `.dockerignore` includes only `dist/`. Template regression tests generate minimal, generic Docker and Helm files in temporary directories and remove them after execution. They do not duplicate application repositories.


## Builder extension contract

The calling orchestrator passes a trusted `builder` input to Initialize. Only registered builders are accepted. `ci/src/builder-registry.js` defines supported builders and their display labels; `ci/src/builders.js` loads common defaults and the selected builder's `ci/builders/<builder>/defaults.yaml` and `schema.json`, merges project overrides, and validates the normalized configuration. The selected builder and its preparation mode are controlled by the registry. Legacy builder-specific runner, cleanup, Trivy and SBOM keys and inactive builder sections are rejected. There are no migration aliases. All projects must use `runners.build`, `runners.quality`, `cleanup.build`, `cleanup.quality`, `security.trivy.build`, and `security.sbom.build`.

Each build workflow must publish a `project_version` output and upload `tmp-build` (one day retention, overwrite enabled), containing:

- `workspace.tar`: build outputs and any modified manifests, relative to the project root.
- `build-metadata.json`: `{ "builder": "npm", "gitSha": "0123456789abcdef0123456789abcdef01234567", "project": { "artifactId": "example", "name": "Example", "version": "1.0.0", "description": "Example application" } }`.
- Optional builder-specific files, such as Maven's `reactor.tar`.

The downstream build and quality jobs verify metadata against the selected builder, version and actual checked-out Git HEAD before restoring outputs. `gitSha` is the full Git object ID (SHA-1 or SHA-256), not a shortened hash or branch name. It identifies the source commit before CI version substitutions, including the actual merge commit on pull requests. Use `build-test-reports`, `build-test-logs`, `build-quality-reports` and `build-sbom` for retained reports (seven days). Each builder also uploads `build-metadata` as a separate seven-day artifact. Publish verifies it against the checked-out commit before registry publication and attaches `build-metadata.json` to GitHub releases alongside common quality and SBOM reports. This retained metadata survives temporary artifact cleanup. Finalize removes temporary artifacts only after success.

To add a builder (e.g. Go, Make or CMake):

1. Register its identifier, display label and preparation mode in `ci/src/builder-registry.js`; add its defaults and schema under `ci/builders/<builder>/`.
2. Add its Build and Quality workflows, and an orchestrator based on the existing nine-job graph. Use static reusable workflow references; select runners and security policies using generic keys.
3. Produce the transfer contract above, including metadata via `ci/src/metadata.js`. Keep tool-specific scanning in the builder's Quality workflow. Do not copy a Maven or npm dependency scanning strategy without checking ecosystem coverage.
4. Choose `templates` to render Docker and Helm source templates using the common metadata, or `none` when the builder already produces the final Dockerfiles/charts in its workspace archive. `maven` is the existing special preparation adapter. A genuinely new preparation mode requires explicit static action wiring in the shared distribution jobs (GitHub does not support dynamic `uses`).
5. Use `<builder>-build` and `<builder>-quality` as job IDs; Slack derives the display labels from the registry. Add an example and regression tests. Existing Maven/npm job IDs remain stable to preserve checks and dependencies.

Go, Make and CMake are extension targets, not implemented builders. Maven retains its five existing commands and preparation profiles. Maven evaluates artifact ID, name and description after the build to create the common metadata. npm retains its five required scripts and Cypress caching. The common template renderer is `ci/src/templates.js`.

When upgrading the framework, start a new workflow run rather than retrying an older run whose artifacts use the previous names.
