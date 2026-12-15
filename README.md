# Maven CI

Copy `.github/workflows/` and `ci/` into the new branch of `bruxless/sre-github-workflow`. Enable access to reusable workflows and actions from the caller repositories. The workflows use GitHub.com's `$/` self-repository action syntax to keep the runtime at the same revision as the workflow.

Copy `examples/patientmanager/build.yml` to the project's `.github/workflows/build.yml` and `examples/patientmanager/ci-config.yaml` to `.github/ci-config.yaml`. The caller must explicitly set `config_file` to a path relative to the checked-out project root (for example `.github/ci-config.yaml`) or an absolute path on the runner inside that workspace. Missing, empty or invalid paths fail initialization. The example caller references the `v2` branch. Change this reference to `main` after merging. Configure existing Slack, Sonar and AWS secrets. The caller must grant `contents: write` and `actions: write`.

## Execution

`initialize → maven-build → [maven-quality, docker-build, helm-build] → publish → finalize`.

Docker images are built in declaration order on one runner. Only images with `publish: true` are scanned, get an SBOM, and are exported for publication. Helm charts are prepared once and packaged in declaration order. The publish job alone receives AWS credentials. Docker archives are compressed once and local image IDs are checked before push. Registry publication across multiple repositories is not atomic.

The project configuration overrides `ci/config/defaults.yaml` recursively; arrays replace defaults. Docker, Helm and Maven paths are relative to the project root. Omit Docker or Helm sections to skip those jobs. Keep images in dependency order. Maven's original compile/integration-test/install sequence is retained. The Maven transfer includes generated targets, modified POMs and repository files created or updated during the build; verify this scope against your POMs on the pilot project. Maven cache keys are role-specific; caches are not the required artifact transport.

Branch families `main`, `release` and `develop` (including slash descendants) allow publication and the Sonar quality gate. Only main and release create releases. Develop appends the run ID and number to the Maven version. Other branches build and scan but do not publish.

Reports and SBOMs are retained for seven days. Temporary artifacts have one-day fallback retention and are removed by finalize, even after failures. A full workflow rerun is needed after cleanup. Releases retain their attached reports. Cleanup is best effort on cancellation. Maven SBOM policy controls report upload, not the Maven plugin itself.

## Tests

Run `npm install --prefix ci --omit=dev`, `npm install --prefix test`, then `npm test --prefix test`. All test sources and test-only dependencies are under `test/`. The test workflow runs Vitest. JavaScript syntax, YAML structure and local workflow references were checked; full GitHub Actions execution, external action compatibility, Maven profiles, ECR and Slack still require a pilot run. Dependency lockfile generation requires npm registry access and is not included in this draft; generate and commit it before production use, then replace npm install with npm ci. Tool/action versions should be verified and pinned before production use.
