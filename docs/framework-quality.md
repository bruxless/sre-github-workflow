# Framework quality and stabilization

[Back to README](../README.md) · [Versioning](versioning.md) · [Release evidence](release-evidence.md)

The central repository is a library of workflows, not a deployable service. Its own
`tests.yml` workflow uses a small dedicated job rather than recursively calling
the service workflows. It validates every branch push, pull request and manual
run. GitHub permissions are read-only; it does not deploy, push branches, create
tags, or publish persistent badge files.

## Checks and reporting

| Check | Policy |
| --- | --- |
| Actionlint, ShellCheck and Bash syntax | Blocking (legacy QA workflow excluded from actionlint; standalone scripts included) |
| ESLint (recommended JS rules) and Ruff (Python correctness rules) | Blocking |
| Vitest and Python unittest | Blocking |
| Coverage (LCOV, Cobertura XML) | Measured, no arbitrary global minimum |
| Release tooling (temporary local and bare Git repositories) | Blocking |
| CycloneDX inventory generation (npm runtime, npm test tools, isolated Python tools) | Blocking |
| Trivy SBOM vulnerability findings | Informative by default, configurable; execution errors always block |
| SonarCloud scan and quality gate | Blocking when enabled, trusted refs only |

The workflow retains `framework-quality` for 30 days: current-run SVG badges,
JSON test results, coverage reports, three SBOMs and three Trivy SARIF reports.
The README uses the native workflow status badge for the compatibility branch.
Per-run badges are also summarized in Actions; they do not extend the consumer
`ci-badges` branch policy. Central Slack and Grafana export are deliberately not
wired into this dedicated job.

Coverage is measured against all `ci/src/*.js` and Python module sources. V8
coverage from the Vitest workers does not include Node processes spawned by
tests, so CLI-only scripts (for example `runtime.js` and `init.js`) can appear
uncovered despite behavioral subprocess tests. Coverage is not fabricated or
excluded to reach a target. Improve coverage collection before imposing a global
threshold. Sonar applies the configured project quality gate.

## GitHub setup

Create or import the private SonarCloud project `bruxless_sre-github-workflow`
under organization `bruxless`. Disable automatic analysis when using the CI
scanner. Add or grant access to the existing organization secret `SONAR_TOKEN`
and set repository Actions variable `CI_SONAR_ENABLED=true`. No new organization
variable is needed. Edit `sonar-project.properties` only if the actual project
key or organization differs. Fork and Dependabot pull requests still run the
non-secret quality checks without contacting SonarCloud.

Optional repository Actions variables:

| Variable | Default | Description |
| --- | --- | --- |
| CI_SONAR_ENABLED | false | Enable authenticated Sonar analysis and gate |
| CI_TRIVY_SEVERITY | HIGH,CRITICAL | Comma-separated severity list for framework tooling scans |
| CI_TRIVY_BLOCK | false | Block matching dependency findings when true |

Existing microservice policies and caller inputs are unchanged. Dependabot
continues to target `v2` for GitHub Actions and both npm packages; Python tooling
is included separately. The npm packages have lockfiles and CI always uses
`npm ci`. Python installs the pinned tooling in a dedicated virtual environment.

## Local validation

From the repository root, with Node 24, Python 3.12 and the listed CLI tools:

```bash
npm ci --prefix ci --omit=dev --ignore-scripts
npm ci --prefix test --ignore-scripts
npm run lint --prefix test
npm run coverage --prefix test
python3 -m venv .venv
source .venv/bin/activate
pip install -r test/requirements-quality.txt
ruff check ci/src test
mkdir -p target/quality/coverage/python
coverage run -m unittest discover -s test -p '*_test.py'
coverage xml -o target/quality/coverage/python/coverage.xml
coverage json -o target/quality/coverage/python/coverage.json
bash test/lint-workflows.sh
bash test/release-ci-test.sh
```

See [configuration stabilization validation](stabilization-validation.md) for the latest local validation results and remaining live checks.

## Audit and promotion checklist

- [x] Remove obsolete scanner comparison fixture code and unlocked npm install fallbacks.
- [x] Add source lint, coverage, dependency inventories and dependency scanning.
- [x] Keep the existing nine-job service graph, release evidence branch selection,
  severity defaults and publication conditions. Do not remove the legacy QA
  workflow without confirmation that no external consumers remain.
- [x] Add local proof verification, including corrupted archives and mismatched
  publication checksums, and validate dry-run/atomic release promotion.
- [ ] Commit this candidate to a validation branch and pass the central workflow
  (with SonarCloud enabled and the security results reviewed).
- [ ] Validate an entirely fresh WebConsole and a Maven pilot run, including a
  representative failed run. Do not reuse artifacts from the trial workflow.
- [ ] Validate a real selected release or evidence-only branch. Download the
  generated ZIP, re-run the verifier, review missing reports, and compare the
  recorded Docker/Helm digests with the actual registry.
- [ ] From a clean checkout of the exact validated candidate, run
  `scripts/release-ci.sh` (dry run), review, then
  `scripts/release-ci.sh --apply` to publish the immutable version tag and
  advance the compatibility branch atomically. Do not create a tag named v2.

The checklist distinguishes local validation from live GitHub and registry
validation. No credentials, real release, or remote tag are needed to run the
local fixtures.

## Candidate verification results

Local validation of this candidate: 164 JavaScript tests and 9 Python tests
passed, ESLint/Ruff/actionlint/ShellCheck passed, and the isolated release
promotion fixture passed. The measured line coverage is 59.72% for JavaScript
and 72.89% for Python, including uninstrumented CLI entry points. Trivy 0.77.0
was run with the actual database and three generated inventories:
no HIGH or CRITICAL findings after upgrading Vitest and its coverage provider.
The original test toolchain had three CRITICAL findings. This is a point-in-time
result with the selected severity filter, not an assurance of zero vulnerabilities.
SonarCloud, GitHub-hosted end-to-end execution and a real registry publication
require the live repository and remain promotion prerequisites.
