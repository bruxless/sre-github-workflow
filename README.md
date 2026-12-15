# Maven CI

Copy `.github/workflows/` and `ci/` into the new branch of `bruxless/sre-github-workflow`. Enable access to reusable workflows and actions from the caller repositories. The workflows use GitHub.com's `$/` self-repository action syntax to keep the runtime at the same revision as the workflow.

Copy `examples/patientmanager/build.yml` to the project's `.github/workflows/build.yml` and `examples/patientmanager/ci-config.yaml` to `.github/ci-config.yaml`. The caller must explicitly set `config_file` to a path relative to the checked-out project root (for example `.github/ci-config.yaml`) or an absolute path on the runner inside that workspace. Missing, empty or invalid paths fail initialization. The example caller references the `v2` branch. Change this reference to `main` after merging. Configure existing Slack, Sonar and AWS secrets. The caller must grant `contents: write` and `actions: write`.

## Execution

`initialize → maven-build → [maven-quality, docker-build, helm-build] → publish → finalize`.

Docker images are built in declaration order on one runner. Only images with `publish: true` are scanned, get an SBOM, and are exported for publication. Helm charts are prepared once and packaged in declaration order. The publish job alone receives AWS credentials. Docker archives are compressed once and local image IDs are checked before push. Registry publication across multiple repositories is not atomic.

The project configuration overrides `ci/config/defaults.yaml` recursively; arrays replace defaults. Docker, Helm and Maven paths are relative to the project root. Omit Docker or Helm sections to skip those jobs. Keep images in dependency order. Maven's original compile/integration-test/install sequence is retained. The Maven transfer includes generated targets, modified POMs and repository files created or updated during the build; verify this scope against your POMs on the pilot project. Maven cache keys are role-specific; caches are not the required artifact transport.

Branch families `main`, `release` and `develop` (including slash descendants) allow publication and the Sonar quality gate. Only main and release create releases. Develop appends the run ID and number to the Maven version. Other branches build and scan but do not publish.

Reports and SBOMs are retained for seven days. Temporary artifacts have one-day fallback retention and are removed by finalize after successful runs. Failed or cancelled runs retain transfer artifacts until expiration so failed jobs can be retried. A full workflow rerun is needed after cleanup or expiration. Releases retain their attached reports. Cleanup is best effort on cancellation. Maven SBOM policy controls report upload, not the Maven plugin itself.

## Tests

Run `npm install --prefix ci --omit=dev`, `npm install --prefix test`, then `npm test --prefix test`. All test sources and test-only dependencies are under `test/`. The test workflow runs Vitest. JavaScript syntax, YAML structure and local workflow references were checked; full GitHub Actions execution, external action compatibility, Maven profiles, ECR and Slack still require a pilot run. Dependency lockfile generation requires npm registry access and is not included in this draft; generate and commit it before production use, then replace npm install with npm ci. Tool/action versions should be verified and pinned before production use.

## Release workflow

Copy `examples/patientmanager/release.yml` to the project's `.github/workflows/release.yml`. Set the repository or organization variable `BRUXLESS_GH_APP_ID` and secret `BRUXLESS_GH_APP_KEY`. The GitHub App needs repository contents write permission and must be allowed to update the protected branches and tags. Dispatch the workflow manually or through the workflow dispatch API. It reads Maven settings from `config_file` on the source branch. Both branches and the annotated release tag are prepared locally before a single atomic push; dry runs never push. A failed merge, version change, changelog check or rejected push prevents any remote ref update. GitHub Actions triggered by the App pushes perform the usual builds and publication; this release workflow does not publish to ECR or create GitHub Releases directly. The release preparation uses a short Bash script for Git and Maven commands, and reuses the JavaScript configuration loader.

## Repository layout

```text
.github/workflows/       Reusable jobs, CI entry point, release and test workflows
ci/action.yml            Exposes the shared runtime directory
ci/actions/disk/         Targeted runner cleanup and disk diagnostics
ci/config/defaults.yaml  Central configuration and security policy
ci/schemas/              Effective configuration schema
ci/src/                  Configuration, CLI orchestration and release preparation
test/unit/               Vitest tests
examples/patientmanager/ Example caller workflows and project configuration
```

## Job responsibilities

| Job | Inputs and work | Outputs |
| --- | --- | --- |
| initialize | Project YAML, defaults, branch rules; initial Slack message | Normalized configuration, flags, build number, Slack timestamp |
| maven-build | Maven cache, version override, compile, integration tests, install | Modified POMs, targets, reactor repository changes, reports and SBOM |
| maven-quality | Restore Maven outputs, SonarCloud and Trivy | Maven security report |
| docker-build | Restore Maven outputs, Docker Prepare, lint, ordered builds, SBOM, Trivy | Final image archive and identity manifest on publishing branches; reports |
| helm-build | Restore Maven outputs, Helm Prepare, lint and package | Packaged charts on publishing branches |
| publish | Import validated deliverables, authenticate to AWS, push images and charts | Registry artifacts and GitHub release assets |
| finalize | Upstream job results | GitHub summary, Slack updates, temporary artifact deletion |

Optional Docker and Helm jobs are skipped for empty lists. Publish accepts an optional skipped job only when the corresponding feature is disabled. A failure in a required job prevents publication. Finalize runs independently of the upstream result, subject to GitHub cancellation behavior.

## Project configuration reference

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
    maven:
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

Caches accelerate subsequent jobs and runs; they are not a reliable mechanism for transporting build outputs. Maven cache keys are computed before changing the project version, with separate job roles to reduce parallel write conflicts. SonarCloud has its own cache. Trivy uses run-specific keys with fallback prefixes and updates its databases normally. Docker build cache is local to the job and is pruned before scanning. Do not use `docker system prune -a`: GitHub Actions may have already created tagged images needed by later steps.

Temporary artifacts (`tmp-maven-build`, `tmp-docker-images`, `tmp-helm-charts`) expire after one day if final cleanup cannot run. Finalize deletes them only after a successful run. Failed or cancelled runs retain them for up to one day from upload. Upload steps replace artifacts with the same name when jobs are rerun. Retained reports use seven days. Release assets remain attached to the GitHub release. After temporary artifacts are deleted, rerun the entire workflow instead of only a downstream job.

Docker export uses a single gzip-compressed archive for the publishable images. The publish job checks their local image IDs against the exported manifest before pushing. Image IDs identify local image contents; they are not the remote registry manifest digest. Registry pushes across several repositories cannot be rolled back atomically.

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
| Trivy reports no space left | Disk diagnostics before and after build cache cleanup; archive size |
| Sonar cannot find classes | Transferred target directories and reactor dependencies |
| Publish is skipped | Branch policy and upstream job results |
| Artifact missing on a retry | Temporary artifacts may have expired or been deleted after success; rerun the full workflow |
| Release push rejected | App permissions, branch/tag protection and concurrent branch changes |
| Slack update fails | Bot scopes, channel access and initial message timestamp |

## Validation before rollout

Use a feature branch of one pilot microservice first, followed by a publishing development branch. Verify the generated Dockerfiles, Helm chart versions, artifact sizes, image identity check, ECR destinations, Slack notifications and cleanup. Test the release workflow with a dry run before permitting a real push. Generate and commit the dependency lockfiles and run the complete Vitest suite. The repository has not yet been validated against the actual Maven POMs or live GitHub/AWS/Slack services.

### Trivy and Hadolint installation

Both scanning jobs use `ci/actions/setup-trivy`, which downloads the pinned Linux x64 release directly from GitHub and checks its SHA-256 against the official release asset digest. Update the version and checksum together. Vulnerability database cache handling remains unchanged. Hadolint is invoked explicitly as `/bin/hadolint` because its container image defines a default CMD rather than an ENTRYPOINT.

The Maven lifecycle is unchanged pending review of the project POMs. A single `mvn install -Pci` without `-DskipTests` is a candidate for eliminating repeated packaging, provided Surefire, Failsafe and other plugins are correctly bound.

### Slack notifications

The CI channel receives one compact message per run, updated when the build ends. A blue attachment indicates a running build, green indicates success, red indicates failure and amber indicates cancellation. The message includes the repository, branch, version when available, and a link to the run. Only failed or cancelled jobs are listed; the full job table remains in the GitHub Actions summary. The release channel receives a separate notification when release publication is enabled.
