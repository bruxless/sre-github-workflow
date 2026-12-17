# Build workflow reference

[Back to README](../README.md) · [Configuration](configuration.md) · [Operations](operations.md)

This reference follows the actual workflow files in the integrity and validation revision. Names and conditions below are copied from source. Conditions that are absent use GitHub Actions normal success gating. Explicit status functions can override that gating.

## 1. Pipeline

```text
Initialize → Maven/NPM Build → Maven/NPM Quality
                                  ├→ Docker Build → Docker Quality ─┐
                                  └→ Helm Build   → Helm Quality   ─┤
                                                                    ↓
                                                                  Publish
                                                                    ↓
                                                                  Finalize
```

Finalize depends on every upstream job, not just Publish. Docker and Helm branches run concurrently after builder Quality. Each reusable job has a fresh job context; do not assume files or environment variables survive across runners.

### Orchestrator `java-microservice-ci-default.yml`

| Job ID | Display name | Dependencies | Delegates to |
| --- | --- | --- | --- |
| `initialize` | ⚙️ Initialize | — | `$/.github/workflows/initialize.yml` |
| `maven-build` | 🔨 Maven · Build & Test | initialize | `$/.github/workflows/maven-build.yml` |
| `maven-quality` | 🛡️ Maven · Quality & Security | initialize, maven-build | `$/.github/workflows/maven-quality.yml` |
| `docker-build` | 🔨 Docker · Build & Test | initialize, maven-build, maven-quality | `$/.github/workflows/docker-build.yml` |
| `docker-quality` | 🛡️ Docker · Quality & Security | initialize, maven-build, docker-build | `$/.github/workflows/docker-quality.yml` |
| `helm-build` | 🔨 Helm · Build & Test | initialize, maven-build, maven-quality | `$/.github/workflows/helm-build.yml` |
| `helm-quality` | 🛡️ Helm · Quality & Security | initialize, maven-build, helm-build | `$/.github/workflows/helm-quality.yml` |
| `publish` | 🚀 Publish Artifacts | initialize, maven-build, maven-quality, docker-build, docker-quality, helm-build, helm-quality | `$/.github/workflows/publish.yml` |
| `finalize` | 🏁 Finalize | initialize, maven-build, maven-quality, docker-build, docker-quality, helm-build, helm-quality, publish | `$/.github/workflows/finalize.yml` |

Publication guard:

```yaml
${{ !cancelled() &&
    needs.initialize.result == 'success' &&
    needs.maven-build.result == 'success' &&
    needs.maven-quality.result == 'success' &&
    (needs.docker-build.result == 'success' ||
      (needs.docker-build.result == 'skipped' && needs.initialize.outputs.docker_enabled == 'false')) &&
    (needs.docker-quality.result == 'success' ||
      (needs.docker-quality.result == 'skipped' && needs.initialize.outputs.docker_enabled == 'false')) &&
    (needs.helm-build.result == 'success' ||
      (needs.helm-build.result == 'skipped' && needs.initialize.outputs.helm_enabled == 'false')) &&
    (needs.helm-quality.result == 'success' ||
      (needs.helm-quality.result == 'skipped' && needs.initialize.outputs.helm_enabled == 'false')) &&
    needs.initialize.outputs.publish_enabled == 'true' }}
```

### Orchestrator `js-web-ci-default.yml`

| Job ID | Display name | Dependencies | Delegates to |
| --- | --- | --- | --- |
| `initialize` | ⚙️ Initialize | — | `$/.github/workflows/initialize.yml` |
| `npm-build` | 🔨 NPM · Build & Test | initialize | `$/.github/workflows/npm-build.yml` |
| `npm-quality` | 🛡️ NPM · Quality & Security | initialize, npm-build | `$/.github/workflows/npm-quality.yml` |
| `docker-build` | 🔨 Docker · Build & Test | initialize, npm-build, npm-quality | `$/.github/workflows/docker-build.yml` |
| `docker-quality` | 🛡️ Docker · Quality & Security | initialize, npm-build, docker-build | `$/.github/workflows/docker-quality.yml` |
| `helm-build` | 🔨 Helm · Build & Test | initialize, npm-build, npm-quality | `$/.github/workflows/helm-build.yml` |
| `helm-quality` | 🛡️ Helm · Quality & Security | initialize, npm-build, helm-build | `$/.github/workflows/helm-quality.yml` |
| `publish` | 🚀 Publish Artifacts | initialize, npm-build, npm-quality, docker-build, docker-quality, helm-build, helm-quality | `$/.github/workflows/publish.yml` |
| `finalize` | 🏁 Finalize | initialize, npm-build, npm-quality, docker-build, docker-quality, helm-build, helm-quality, publish | `$/.github/workflows/finalize.yml` |

Publication guard:

```yaml
${{ !cancelled() &&
    needs.initialize.result == 'success' &&
    needs.npm-build.result == 'success' &&
    needs.npm-quality.result == 'success' &&
    (needs.docker-build.result == 'success' ||
      (needs.docker-build.result == 'skipped' && needs.initialize.outputs.docker_enabled == 'false')) &&
    (needs.docker-quality.result == 'success' ||
      (needs.docker-quality.result == 'skipped' && needs.initialize.outputs.docker_enabled == 'false')) &&
    (needs.helm-build.result == 'success' ||
      (needs.helm-build.result == 'skipped' && needs.initialize.outputs.helm_enabled == 'false')) &&
    (needs.helm-quality.result == 'success' ||
      (needs.helm-quality.result == 'skipped' && needs.initialize.outputs.helm_enabled == 'false')) &&
    needs.initialize.outputs.publish_enabled == 'true' }}
```

### Common Slack retry interface

All maintained CI jobs after Initialize receive `slack_initialize_attempt` (optional string), the original `slack_message_ts` and `slack_channel_id_ci`, plus the existing `SLACK_BOT_TOKEN` secret. These are passed by the central orchestrators; callers do not change. Only retry notification steps receive that token as environment data. A partial retry can enter any job, so each retried job may update the same in-progress message; no additional Slack message is posted. Full retries skip these updates when Initialize already ran in the current attempt.

## `initialize.yml`

Send Slack first, resolve branch policy, merge configuration and output normalized JSON. No build is performed.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `builder` | string | true | — |
| `config_file` | string | true | — |
| `slack_channel_id_ci` | string | true | — |

Secrets: `SLACK_BOT_TOKEN` (required).

Outputs: `config`, `docker_enabled`, `helm_enabled`, `publish_enabled`, `release_enabled`, `develop`, `build_number`, `slack_message_ts`, `slack_initialize_attempt`.

Runner: `ubuntu-26.04`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 2 | 🏷️ Record initialization attempt | Write `GITHUB_RUN_ATTEMPT` to outputs | Default success gating | No |
| 3 | 📥 Restore Slack message identity | `actions/download-artifact@v8` | Attempt > 1 | Yes |
| 4 | 💬 Notify Slack · Build started | `node "$CI_RUNTIME/src/slack-lifecycle.js" initialize` | Default success gating | Yes |
| 5 | 📤 Save Slack message identity | `actions/upload-artifact@v7` | A new message identity has been saved | Yes |
| 6 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 7 | 📦 Install configuration dependencies | `if [[ -f "$CI_RUNTIME/package-lock.json" ]]` (see workflow for complete script) | Default success gating | No |
| 8 | 🔍 Validate configuration | `node "$CI_RUNTIME/src/init.js"` | Default success gating | No |

### Artifact and cache paths

The `ci-slack-notification` artifact stores the message identity only (30-day requested retention). It is not a transfer artifact and is excluded from successful-build cleanup.

### Shell commands

**📦 Install configuration dependencies**

```bash
if [[ -f "$CI_RUNTIME/package-lock.json" ]]; then
  npm ci --prefix "$CI_RUNTIME" --omit=dev --ignore-scripts
else
  echo '::warning::CI runtime lockfile missing; generate and commit ci/package-lock.json'
  npm install --prefix "$CI_RUNTIME" --omit=dev --ignore-scripts
fi
```

**🔍 Validate configuration**

```bash
node "$CI_RUNTIME/src/init.js"
```

## `maven-build.yml`

Build the Maven reactor once for artifact transfer, retaining the five explicitly agreed lifecycle commands. Maven lifecycle phases can repeat; reports reflect files left by the project plugins.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `build_number` | string | true | — |
| `develop` | string | true | — |

Outputs: `project_version`.

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.build }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ☕ Setup Java | `actions/setup-java@v6.3.0` | Default success gating | No |
| 5 | 💾 Restore Maven cache | `actions/cache/restore@v6` | Default success gating | No |
| 6 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 7 | 🏷️ Override project version | `source "$CI_RUNTIME/src/maven-version.sh"` (see workflow for complete script) | `${{ inputs.develop == 'true' }}` | No |
| 8 | 🏷️ Retrieve project version | `source "$CI_RUNTIME/src/maven-version.sh"` (see workflow for complete script) | Default success gating | No |
| 9 | ⚙️ Mark reactor install time | `touch "$RUNNER_TEMP/reactor-start"` | Default success gating | No |
| 10 | 🧹 Remove stale Maven SBOM | `rm -f target/bom.json target/bom.xml` | `${{ fromJSON(inputs.config).security.trivy.build.enabled \|\| fromJSON(inputs.config).security.sbom.build.enabled }}` | No |
| 11 | 🔨 Maven compile | `mvn -B compile -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"` | Default success gating | No |
| 12 | 🧪 Maven unit tests | `mvn -B test -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"` | Default success gating | No |
| 13 | 📊 Collect unit test metrics | `python3 "$CI_RUNTIME/src/test-summary.py" maven --badge-metrics` | `${{ always() && (fromJSON(inputs.config).badges.enabled \|\| inputs.evidence_enabled == 'true' \|\| (fromJSON(inputs.config).metrics.influxdb.enabled && github.ref_type == 'branch' && contains(fromJSON(inputs.config).metrics.influxdb.branches, github.ref_name))) && (steps.unit_tests.outcome == 'success' \|\| steps.unit_tests.outcome == 'failure') }}` | Yes |
| 14 | 📦 Maven package | `mvn -B package -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"` | Default success gating | No |
| 15 | 🧪 Maven integration tests | `mvn -B integration-test verify -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"` | Default success gating | No |
| 16 | 📊 Collect integration test metrics | `python3 "$CI_RUNTIME/src/test-summary.py" maven --badge-metrics` | `${{ always() && (fromJSON(inputs.config).badges.enabled \|\| inputs.evidence_enabled == 'true' \|\| (fromJSON(inputs.config).metrics.influxdb.enabled && github.ref_type == 'branch' && contains(fromJSON(inputs.config).metrics.influxdb.branches, github.ref_name))) && (steps.integration_tests.outcome == 'success' \|\| steps.integration_tests.outcome == 'failure') }}` | Yes |
| 17 | 📦 Maven install | `mvn -B install -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"` | Default success gating | No |
| 18 | 🔍 Validate and transfer Maven SBOM | `rm -f "$RUNNER_TEMP/build/maven-bom.json"` (see workflow for complete script) | `${{ fromJSON(inputs.config).security.trivy.build.enabled }}` | No |
| 19 | 📊 Merge badge test metrics | `python3 "$CI_RUNTIME/src/test-summary.py" maven --merge-badge-metrics` | `${{ always() && (fromJSON(inputs.config).badges.enabled \|\| inputs.evidence_enabled == 'true' \|\| (fromJSON(inputs.config).metrics.influxdb.enabled && github.ref_type == 'branch' && contains(fromJSON(inputs.config).metrics.influxdb.branches, github.ref_name))) }}` | Yes |
| 20 | 📊 Summarize available test reports | `if [[ -n "${CI_RUNTIME:-}" ]] && command -v python3 >/dev/null 2>&1` (see workflow for complete script) | `${{ always() }}` | Yes |
| 21 | 📤 Upload build-test-logs | `actions/upload-artifact@v7 · build-test-logs` | `${{ failure() }}` | No |
| 22 | 📤 Upload build-test-reports | `actions/upload-artifact@v7 · build-test-reports` | `${{ always() }}` | No |
| 23 | 📊 Summarize build SBOM | `if [[ -n "${CI_RUNTIME:-}" ]]` (see workflow for complete script) | `${{ always() && (fromJSON(inputs.config).security.sbom.build.enabled \|\| fromJSON(inputs.config).security.trivy.build.enabled) }}` | Yes |
| 24 | 📤 Upload release-build-sbom | `actions/upload-artifact@v7 · release-build-sbom` | `${{ always() && (fromJSON(inputs.config).security.sbom.build.enabled \|\| fromJSON(inputs.config).security.trivy.build.enabled) }}` | No |
| 25 | 📦 Archive Maven outputs | `mkdir -p "$RUNNER_TEMP/build"` (see workflow for complete script) | Default success gating | No |
| 26 | 📋 Write build metadata | `source "$CI_RUNTIME/src/maven-version.sh"` (see workflow for complete script) | Default success gating | No |
| 27 | 📤 Upload build metadata | `actions/upload-artifact@v7 · build-metadata` | Default success gating | No |
| 28 | 🔍 Generate transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/build"` | Default success gating | No |
| 29 | 📤 Upload tmp-build | `actions/upload-artifact@v7 · tmp-build` | `${{ success() }}` | No |
| 30 | 💾 Save Maven cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.maven.outcome == 'success' && steps.maven.outputs.cache-hit != 'true' }}` | No |
| 31 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 💾 Restore Maven cache | ${{ runner.os }}-maven-build-${{ hashFiles('**/pom.xml') }} | ~/.m2/repository | — | ${{ runner.os }}-maven-build-<br>${{ runner.os }}-maven-<br> |
| 📤 Upload build-test-logs | build-test-logs | **/*.log | 7 | — |
| 📤 Upload build-test-reports | build-test-reports | **/test-reports<br>**/surefire-reports<br>**/failsafe-reports<br> | 7 | — |
| 📤 Upload release-build-sbom | release-build-sbom | target/bom.* | 7 | — |
| 📤 Upload build metadata | build-metadata | ${{ runner.temp }}/build/build-metadata.json | 7 | — |
| 📤 Upload tmp-build | tmp-build | ${{ runner.temp }}/build | 1 | — |
| 💾 Save Maven cache | ${{ steps.maven.outputs.cache-primary-key }} | ~/.m2/repository | — | — |

### Shell commands

**🏷️ Override project version**

```bash
source "$CI_RUNTIME/src/maven-version.sh"
version=$(maven_version)
mvn -B versions:set -Pci -DgenerateBackupPoms=false "-DnewVersion=$version-$BUILD_NUMBER" --file "$POM_FILE"
```

**🏷️ Retrieve project version**

```bash
source "$CI_RUNTIME/src/maven-version.sh"
version=$(maven_version)
echo "Resolved project version: $version"
printf 'project_version=%s\n' "$version" >> "$GITHUB_OUTPUT"
```

**⚙️ Mark reactor install time**

```bash
touch "$RUNNER_TEMP/reactor-start"
```

**🔨 Maven compile**

```bash
mvn -B compile -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"
```

**🧪 Maven unit tests**

```bash
mvn -B test -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"
```

**📦 Maven package**

```bash
mvn -B package -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"
```

**🧪 Maven integration tests**

```bash
mvn -B integration-test verify -Pci "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"
```

**🧹 Remove stale Maven SBOM**

```bash
rm -f target/bom.json target/bom.xml
```

**📦 Maven install**

```bash
mvn -B install -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"
```

**🔍 Validate and transfer Maven SBOM**

```bash
rm -f "$RUNNER_TEMP/build/maven-bom.json"
node "$CI_RUNTIME/src/maven-sbom.js" target/bom.json "$PROJECT_VERSION"
mkdir -p "$RUNNER_TEMP/build"
cp target/bom.json "$RUNNER_TEMP/build/maven-bom.json"
```

**📊 Summarize available test reports**

```bash
if [[ -n "${CI_RUNTIME:-}" ]] && command -v python3 >/dev/null 2>&1; then
  python3 "$CI_RUNTIME/src/test-summary.py" maven
else
  echo 'Test report summary unavailable; see test output and artifacts.'
fi
```

**📊 Summarize build SBOM**

```bash
if [[ -n "${CI_RUNTIME:-}" ]]; then node "$CI_RUNTIME/src/runtime.js" sbom-summary; fi
```

**📦 Archive Maven outputs**

```bash
mkdir -p "$RUNNER_TEMP/build"
find . -name .git -prune -o \( -name target -type d -print -prune \) -o \( -name pom.xml -type f -print \) | tar -cf "$RUNNER_TEMP/build/workspace.tar" -T -
(cd ~/.m2/repository && find . -type f -newer "$RUNNER_TEMP/reactor-start" -print | tar -cf "$RUNNER_TEMP/build/reactor.tar" -T -)
```

**📋 Write build metadata**

```bash
source "$CI_RUNTIME/src/maven-version.sh"
PROJECT_ARTIFACT_ID=$(maven_property project.artifactId)
PROJECT_NAME=$(maven_property project.name)
PROJECT_DESCRIPTION=$(maven_property project.description)
[[ -n "$PROJECT_NAME" && "$PROJECT_NAME" != "null object or invalid expression" ]] || PROJECT_NAME="$PROJECT_ARTIFACT_ID"
[[ "$PROJECT_DESCRIPTION" != "null object or invalid expression" ]] || PROJECT_DESCRIPTION=""
export PROJECT_ARTIFACT_ID PROJECT_NAME PROJECT_DESCRIPTION
node "$CI_RUNTIME/src/metadata.js" write maven "$RUNNER_TEMP/build/build-metadata.json"
```

**🔍 Generate transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/build"
```

## `maven-quality.yml`

Restore the same POMs, targets and reactor dependencies. Analyze with Sonar Maven scanner, gate publishing branches, then scan the transferred CycloneDX dependency SBOM. Maven SBOM is generated by project plugins in Build.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `build_number` | string | true | — |
| `project_version` | string | true | — |
| `sonar_organization` | string | false | — |
| `sonar_host_url` | string | true | — |
| `sonar_project_key` | string | false | — |
| `publish_enabled` | string | true | — |

Secrets: `SONAR_TOKEN` (optional).

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.quality }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | `always()` | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | ☕ Setup Java | `actions/setup-java@v6.3.0` | Default success gating | No |
| 6 | 💾 Restore Maven cache | `actions/cache/restore@v6` | Default success gating | No |
| 7 | 📥 Download tmp-build | `actions/download-artifact@v8 · tmp-build` | Default success gating | No |
| 8 | 🔍 Verify transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/build"` | Default success gating | No |
| 9 | 📥 Restore Maven build | `node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/build/build-metadata.json"` (see workflow for complete script) | Default success gating | No |
| 10 | 💾 Restore SonarCloud cache | `actions/cache/restore@v6` | Default success gating | No |
| 11 | 🔍 Validate SonarCloud configuration | `for key in SONAR_TOKEN SONAR_ORG SONAR_HOST SONAR_PROJECT` (see workflow for complete script) | `${{ fromJSON(inputs.config).security.sonar.enabled }}` | No |
| 12 | 🔍 SonarCloud scan | `mvn -B org.sonarsource.scanner.maven:sonar-maven-plugin:sonar -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" "-Dsonar.organization=$SONAR_ORG" "-Dsonar.host.url=$SONAR_HOST" "-Dsonar.projectKey=$SONAR_PROJECT" --file "$POM_FILE"` | `${{ fromJSON(inputs.config).security.sonar.enabled }}` | No |
| 13 | 🛡️ SonarCloud quality gate | `sonarsource/sonarqube-quality-gate-action@v1.2.1` | `${{ fromJSON(inputs.config).security.sonar.enabled && fromJSON(inputs.config).security.sonar.quality_gate && inputs.publish_enabled == 'true' }}` | No |
| 14 | 📊 Collect SonarCloud badge metrics | `node "$CI_RUNTIME/src/badge-sonar.js"` | `${{ !cancelled() && (fromJSON(inputs.config).badges.enabled \|\| inputs.evidence_enabled == 'true' \|\| (fromJSON(inputs.config).metrics.influxdb.enabled && github.ref_type == 'branch' && contains(fromJSON(inputs.config).metrics.influxdb.branches, github.ref_name))) && steps.sonar_scan.outcome == 'success' }}` | Yes |
| 15 | 📊 SonarCloud summary | `printf '## SonarCloud\n\n- Configuration check: %s\n- Analysis: %s\n- Quality gate step: %s\n' "$CONFIG_RESULT" "$SCAN_RESULT" "$GATE_RESULT" >> "$GITHUB_STEP_SUMMARY"` (see workflow for complete script) | `${{ !cancelled() && fromJSON(inputs.config).security.sonar.enabled }}` | Yes |
| 16 | 💾 Restore Trivy cache | `actions/cache/restore@v6` | `${{ !cancelled() && fromJSON(inputs.config).security.trivy.build.enabled }}` | No |
| 17 | 🛡️ Setup Trivy | `$/ci/actions/setup-trivy` | `${{ !cancelled() && fromJSON(inputs.config).security.trivy.build.enabled }}` | No |
| 18 | 🛡️ Scan Maven dependency SBOM with Trivy | `node "$CI_RUNTIME/src/runtime.js" build-scan` | `${{ !cancelled() && steps.trivy_setup.outcome == 'success' && steps.restore_build.outcome == 'success' }}` | No |
| 19 | 📤 Upload release-build-quality | `actions/upload-artifact@v7 · release-build-quality` | `${{ always() }}` | No |
| 20 | 💾 Save Maven cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.maven.outcome == 'success' && steps.maven.outputs.cache-hit != 'true' }}` | No |
| 21 | 💾 Save SonarCloud cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.sonar.outcome == 'success' && steps.sonar.outputs.cache-hit != 'true' }}` | No |
| 22 | 💾 Save Trivy cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.trivy.outcome == 'success' && steps.trivy.outputs.cache-hit != 'true' }}` | No |
| 23 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 💾 Restore Maven cache | ${{ runner.os }}-maven-quality-${{ hashFiles('**/pom.xml') }} | ~/.m2/repository | — | ${{ runner.os }}-maven-quality-<br>${{ runner.os }}-maven-<br> |
| 📥 Download tmp-build | tmp-build | ${{ runner.temp }}/build | — | — |
| 💾 Restore SonarCloud cache | ${{ runner.os }}-sonar-quality-${{ hashFiles('**/pom.xml') }} | ~/.sonar/cache | — | ${{ runner.os }}-sonar-quality-<br>${{ runner.os }}-sonar-<br> |
| 💾 Restore Trivy cache | ${{ runner.os }}-trivy-maven-${{ hashFiles('**/pom.xml') }}-${{ github.run_id }} | ${{ runner.temp }}/trivy | — | ${{ runner.os }}-trivy-maven-<br>${{ runner.os }}-trivy-<br> |
| 📤 Upload release-build-quality | release-build-quality | ${{ runner.temp }}/ci-reports/*.sarif | 7 | — |
| 💾 Save Maven cache | ${{ steps.maven.outputs.cache-primary-key }} | ~/.m2/repository | — | — |
| 💾 Save SonarCloud cache | ${{ steps.sonar.outputs.cache-primary-key }} | ~/.sonar/cache | — | — |
| 💾 Save Trivy cache | ${{ steps.trivy.outputs.cache-primary-key }} | ${{ runner.temp }}/trivy | — | — |

### Shell commands

**🔍 Verify transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/build"
```

**📥 Restore Maven build**

```bash
node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/build/build-metadata.json"
tar -xf "$RUNNER_TEMP/build/workspace.tar"
if [[ -f "$RUNNER_TEMP/build/reactor.tar" ]]; then
  mkdir -p ~/.m2/repository
  tar -xf "$RUNNER_TEMP/build/reactor.tar" -C ~/.m2/repository
fi
```

**🔍 Validate SonarCloud configuration**

```bash
for key in SONAR_TOKEN SONAR_ORG SONAR_HOST SONAR_PROJECT; do
  if [[ -z "${!key}" ]]; then
    echo "::error::Missing SonarCloud configuration: $key"
    exit 1
  fi
done
printf 'SonarCloud server: %s\nOrganization: %s\nProject: %s\nToken: configured (not validated)\n' "$SONAR_HOST" "$SONAR_ORG" "$SONAR_PROJECT"
```

**🔍 SonarCloud scan**

```bash
mvn -B org.sonarsource.scanner.maven:sonar-maven-plugin:sonar -Pci -DskipTests "-Dfull.build.number=$BUILD_NUMBER" "-Dsonar.organization=$SONAR_ORG" "-Dsonar.host.url=$SONAR_HOST" "-Dsonar.projectKey=$SONAR_PROJECT" --file "$POM_FILE"
```

**📊 SonarCloud summary**

```bash
printf '## SonarCloud\n\n- Configuration check: %s\n- Analysis: %s\n- Quality gate step: %s\n' "$CONFIG_RESULT" "$SCAN_RESULT" "$GATE_RESULT" >> "$GITHUB_STEP_SUMMARY"
if [[ -n "$GATE_STATUS" ]]; then
  printf '%s\n' "- Reported quality gate status: $GATE_STATUS" >> "$GITHUB_STEP_SUMMARY"
fi
if [[ "$SCAN_RESULT" == failure ]]; then
  echo '::error::SonarCloud analysis failed. Check scanner output for authentication, organization, project permissions or connectivity errors.'
fi
if [[ "$GATE_STATUS" == FAILED ]]; then
  echo '::error::SonarCloud quality gate rejected the analysis.'
elif [[ "$GATE_RESULT" == failure ]]; then
  echo '::error::SonarCloud quality gate check failed. See the gate action output to distinguish a rejected gate from a communication error.'
fi
file=target/sonar/report-task.txt
if [[ "$SCAN_RESULT" == success && -f "$file" ]]; then
  grep '^dashboardUrl=' "$file" | cut -d= -f2- >> "$GITHUB_STEP_SUMMARY" || true
fi
```

**🛡️ Scan Maven dependency SBOM with Trivy**

```bash
node "$CI_RUNTIME/src/runtime.js" build-scan
```

## `npm-build.yml`

Resolve and apply the CI version, verify required scripts, install from lockfile, build and test. dist is mandatory.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `build_number` | string | true | — |
| `develop` | string | true | — |

Outputs: `project_version`.

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.build }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | 🟢 Setup Node.js | `actions/setup-node@v7` | Default success gating | No |
| 6 | 🏷️ Resolve project version | `node "$CI_RUNTIME/src/npm.js" version` | Default success gating | No |
| 7 | 💾 Restore Cypress cache | `actions/cache@v6` | Default success gating | No |
| 8 | 📦 Install npm dependencies | `npm ci` | Default success gating | No |
| 9 | 🔨 Build application | `npm run build` | Default success gating | No |
| 10 | 🧪 Run unit tests | `npm run test:unit` | Default success gating | No |
| 11 | 🧪 Run integration tests | `npm run test:integration` | Default success gating | No |
| 12 | 📊 Summarize available test reports | `if [[ -n "${CI_RUNTIME:-}" ]] && command -v python3 >/dev/null 2>&1` (see workflow for complete script) | `${{ always() }}` | Yes |
| 13 | 📤 Upload npm test reports | `actions/upload-artifact@v7 · build-test-reports` | `${{ always() }}` | No |
| 14 | 📦 Archive npm outputs | `test -d dist` | Default success gating | No |
| 15 | 📋 Write build metadata | `node "$CI_RUNTIME/src/npm.js" metadata "$RUNNER_TEMP/build/build-metadata.json"` | Default success gating | No |
| 16 | 📤 Upload build metadata | `actions/upload-artifact@v7 · build-metadata` | Default success gating | No |
| 17 | 🔍 Generate transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/build"` | Default success gating | No |
| 18 | 📤 Upload tmp-build | `actions/upload-artifact@v7 · tmp-build` | Default success gating | No |
| 19 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 💾 Restore Cypress cache | ${{ runner.os }}-${{ runner.arch }}-cypress-${{ hashFiles('package-lock.json') }} | ~/.cache/Cypress | — | ${{ runner.os }}-${{ runner.arch }}-cypress-<br> |
| 📤 Upload npm test reports | build-test-reports | target/tests<br>coverage<br> | 7 | — |
| 📤 Upload build metadata | build-metadata | ${{ runner.temp }}/build/build-metadata.json | 7 | — |
| 📤 Upload tmp-build | tmp-build | ${{ runner.temp }}/build | 1 | — |

### Shell commands

**🏷️ Resolve project version**

```bash
node "$CI_RUNTIME/src/npm.js" version
```

**📦 Install npm dependencies**

```bash
npm ci
```

**🔨 Build application**

```bash
npm run build
```

**🧪 Run unit tests**

```bash
npm run test:unit
```

**🧪 Run integration tests**

```bash
npm run test:integration
```

**📊 Summarize available test reports**

```bash
if [[ -n "${CI_RUNTIME:-}" ]] && command -v python3 >/dev/null 2>&1; then
  python3 "$CI_RUNTIME/src/test-summary.py" npm
else
  echo 'Test report summary unavailable; see test output and artifacts.'
fi
```

**📦 Archive npm outputs**

```bash
test -d dist
mkdir -p "$RUNNER_TEMP/build"
paths=(package.json package-lock.json dist)
for path in target/tests coverage; do
  if [[ -d "$path" ]]; then paths+=("$path"); fi
done
tar -cf "$RUNNER_TEMP/build/workspace.tar" "${paths[@]}"
```

**📋 Write build metadata**

```bash
node "$CI_RUNTIME/src/npm.js" metadata "$RUNNER_TEMP/build/build-metadata.json"
```

**🔍 Generate transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/build"
```

## `npm-quality.yml`

Restore build outputs; reinstall dependencies without Cypress binary download; lint, run Sonar, generate and scan the flat CycloneDX SBOM.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `project_version` | string | true | — |
| `publish_enabled` | string | true | — |
| `sonar_organization` | string | false | — |
| `sonar_host_url` | string | true | — |
| `sonar_project_key` | string | false | — |

Secrets: `SONAR_TOKEN` (optional).

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.quality }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | 📥 Download tmp-build | `actions/download-artifact@v8 · tmp-build` | Default success gating | No |
| 6 | 🔍 Verify transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/build"` | Default success gating | No |
| 7 | 📥 Restore npm build | `node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/build/build-metadata.json"` (see workflow for complete script) | Default success gating | No |
| 8 | 🟢 Setup Node.js | `actions/setup-node@v7` | Default success gating | No |
| 9 | 📦 Install npm dependencies | `npm ci` | Default success gating | No |
| 10 | 🔍 Run ESLint | `npm run lint` | Default success gating | No |
| 11 | 📊 Summarize ESLint findings | `if [[ -n "${CI_RUNTIME:-}" ]]` (see workflow for complete script) | `${{ always() }}` | Yes |
| 12 | 🔍 Validate SonarCloud configuration | `for key in SONAR_TOKEN SONAR_ORG SONAR_HOST SONAR_PROJECT` (see workflow for complete script) | `${{ fromJSON(inputs.config).security.sonar.enabled }}` | No |
| 13 | 🔍 SonarCloud scan | `SonarSource/sonarqube-scan-action@v8.3.0` | `${{ fromJSON(inputs.config).security.sonar.enabled }}` | No |
| 14 | 🛡️ SonarCloud quality gate | `sonarsource/sonarqube-quality-gate-action@v1.2.1` | `${{ fromJSON(inputs.config).security.sonar.enabled && fromJSON(inputs.config).security.sonar.quality_gate && inputs.publish_enabled == 'true' }}` | No |
| 15 | 📊 Collect SonarCloud badge metrics | `node "$CI_RUNTIME/src/badge-sonar.js"` | `${{ !cancelled() && (fromJSON(inputs.config).badges.enabled \|\| inputs.evidence_enabled == 'true' \|\| (fromJSON(inputs.config).metrics.influxdb.enabled && github.ref_type == 'branch' && contains(fromJSON(inputs.config).metrics.influxdb.branches, github.ref_name))) && steps.sonar_scan.outcome == 'success' }}` | Yes |
| 16 | 📊 SonarCloud summary | `printf '## SonarCloud\n\n- Configuration check: %s\n- Analysis: %s\n- Quality gate step: %s\n' "$CONFIG_RESULT" "$SCAN_RESULT" "$GATE_RESULT" >> "$GITHUB_STEP_SUMMARY"` (see workflow for complete script) | `${{ !cancelled() && fromJSON(inputs.config).security.sonar.enabled }}` | Yes |
| 17 | 📋 Generate npm SBOM | `rm -f target/bom.json target/bom.xml` (see workflow for complete script) | `${{ !cancelled() && steps.npm_install.outcome == 'success' && (fromJSON(inputs.config).security.sbom.build.enabled \|\| fromJSON(inputs.config).security.trivy.build.enabled) }}` | No |
| 18 | 💾 Restore Trivy cache | `actions/cache/restore@v6` | `${{ !cancelled() && fromJSON(inputs.config).security.trivy.build.enabled }}` | No |
| 19 | 🛡️ Setup Trivy | `$/ci/actions/setup-trivy` | `${{ !cancelled() && fromJSON(inputs.config).security.trivy.build.enabled }}` | No |
| 20 | 🛡️ Scan npm dependency SBOM with Trivy | `node "$CI_RUNTIME/src/runtime.js" build-scan` | `${{ !cancelled() && steps.trivy_setup.outcome == 'success' && steps.npm_sbom.outcome == 'success' }}` | No |
| 21 | 📤 Upload npm quality reports | `actions/upload-artifact@v7 · release-build-quality` | `${{ always() }}` | No |
| 22 | 📊 Summarize build SBOM | `if [[ -n "${CI_RUNTIME:-}" ]]` (see workflow for complete script) | `${{ always() && (fromJSON(inputs.config).security.sbom.build.enabled \|\| fromJSON(inputs.config).security.trivy.build.enabled) }}` | Yes |
| 23 | 📤 Upload build SBOM | `actions/upload-artifact@v7 · release-build-sbom` | `${{ always() && (fromJSON(inputs.config).security.sbom.build.enabled \|\| fromJSON(inputs.config).security.trivy.build.enabled) }}` | No |
| 24 | 💾 Save Trivy cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.trivy.outcome == 'success' && steps.trivy.outputs.cache-hit != 'true' }}` | No |
| 25 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📥 Download tmp-build | tmp-build | ${{ runner.temp }}/build | — | — |
| 💾 Restore Trivy cache | ${{ runner.os }}-trivy-npm-${{ hashFiles('package-lock.json') }}-${{ github.run_id }} | ${{ runner.temp }}/trivy | — | ${{ runner.os }}-trivy-npm-<br>${{ runner.os }}-trivy-<br> |
| 📤 Upload npm quality reports | release-build-quality | target/eslint_npm.sarif<br>${{ runner.temp }}/ci-reports/*.sarif<br> | 7 | — |
| 📤 Upload build SBOM | release-build-sbom | target/bom.* | 7 | — |
| 💾 Save Trivy cache | ${{ steps.trivy.outputs.cache-primary-key }} | ${{ runner.temp }}/trivy | — | — |

### Shell commands

**🔍 Verify transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/build"
```

**📥 Restore npm build**

```bash
node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/build/build-metadata.json"
tar -xf "$RUNNER_TEMP/build/workspace.tar"
```

**📦 Install npm dependencies**

```bash
npm ci
```

**🔍 Run ESLint**

```bash
npm run lint
```

**📊 Summarize ESLint findings**

```bash
if [[ -n "${CI_RUNTIME:-}" ]]; then node "$CI_RUNTIME/src/runtime.js" eslint-summary; fi
```

**🔍 Validate SonarCloud configuration**

```bash
for key in SONAR_TOKEN SONAR_ORG SONAR_HOST SONAR_PROJECT; do
  if [[ -z "${!key}" ]]; then
    echo "::error::Missing SonarCloud configuration: $key"
    exit 1
  fi
done
printf 'SonarCloud server: %s\nOrganization: %s\nProject: %s\nToken: configured (not validated)\n' "$SONAR_HOST" "$SONAR_ORG" "$SONAR_PROJECT"
```

**📊 SonarCloud summary**

```bash
printf '## SonarCloud\n\n- Configuration check: %s\n- Analysis: %s\n- Quality gate step: %s\n' "$CONFIG_RESULT" "$SCAN_RESULT" "$GATE_RESULT" >> "$GITHUB_STEP_SUMMARY"
if [[ -n "$GATE_STATUS" ]]; then
  printf '%s\n' "- Reported quality gate status: $GATE_STATUS" >> "$GITHUB_STEP_SUMMARY"
fi
if [[ "$SCAN_RESULT" == failure ]]; then
  echo '::error::SonarCloud analysis failed. Check scanner output for authentication, organization, project permissions or connectivity errors.'
fi
if [[ "$GATE_STATUS" == FAILED ]]; then
  echo '::error::SonarCloud quality gate rejected the analysis.'
elif [[ "$GATE_RESULT" == failure ]]; then
  echo '::error::SonarCloud quality gate check failed. See the gate action output to distinguish a rejected gate from a communication error.'
fi
file=.scannerwork/report-task.txt
if [[ "$SCAN_RESULT" == success && -f "$file" ]]; then
  grep '^dashboardUrl=' "$file" | cut -d= -f2- >> "$GITHUB_STEP_SUMMARY" || true
fi
```

**📋 Generate npm SBOM**

```bash
rm -f target/bom.json target/bom.xml
npm run cyclonedx
```

**🛡️ Scan npm dependency SBOM with Trivy**

```bash
node "$CI_RUNTIME/src/runtime.js" build-scan
```

**📊 Summarize build SBOM**

```bash
if [[ -n "${CI_RUNTIME:-}" ]]; then node "$CI_RUNTIME/src/runtime.js" sbom-summary; fi
```

## `docker-build.yml`

Prepare distribution from exact build outputs, validate all Dockerfiles, build sequentially on one daemon and export final images only. Local intermediate images can be used by later Dockerfiles.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `build_number` | string | true | — |
| `project_version` | string | true | — |

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.docker_build }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | ⚙️ Prepare Docker distribution | `$/ci/actions/prepare-distribution` | Default success gating | No |
| 6 | 🔍 Lint Dockerfiles with Hadolint | `node "$CI_RUNTIME/src/runtime.js" docker-lint` | Default success gating | No |
| 7 | 🔨 Build images | `node "$CI_RUNTIME/src/runtime.js" docker-build` | Default success gating | No |
| 8 | 🧹 Clean build cache | `docker builder prune --all --force` | `${{ runner.environment == 'github-hosted' && fromJSON(inputs.config).cleanup.docker_build_cache }}` | No |
| 9 | 📤 Upload release-docker-lint | `actions/upload-artifact@v7 · release-docker-lint` | `${{ always() }}` | No |
| 10 | 🧹 Release disk space before export | `rm -rf "$RUNNER_TEMP/build"` | `${{ success() && runner.environment == 'github-hosted' && fromJSON(inputs.config).cleanup.docker_before_export }}` | No |
| 11 | 📦 Export Docker images | `node "$CI_RUNTIME/src/runtime.js" docker-export` | Default success gating | No |
| 12 | 🔍 Generate transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/ci-transfer"` | Default success gating | No |
| 13 | 📤 Upload tmp-docker-images | `actions/upload-artifact@v7 · tmp-docker-images` | Default success gating | No |
| 14 | 💽 Disk diagnostics | `$/ci/actions/disk` | `always()` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📤 Upload release-docker-lint | release-docker-lint | ${{ runner.temp }}/ci-reports | 7 | — |
| 📤 Upload tmp-docker-images | tmp-docker-images | ${{ runner.temp }}/ci-transfer | 1 | — |

### Shell commands

**🔍 Lint Dockerfiles with Hadolint**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-lint
```

**🔨 Build images**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-build
```

**🧹 Clean build cache**

```bash
docker builder prune --all --force
df -h /
```

**🧹 Release disk space before export**

```bash
rm -rf "$RUNNER_TEMP/build"
if [[ '${{ fromJSON(inputs.config).preparation.mode }}' == 'maven' ]]; then
  rm -rf ~/.m2/repository
fi
df -h /
```

**📦 Export Docker images**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-export
```

**🔍 Generate transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/ci-transfer"
```

## `docker-quality.yml`

Load the exported images, verify local image identities, generate CycloneDX SBOMs and run Trivy on those SBOMs. No rebuilding. The optional project `.trivyignore` is transferred unchanged as `trivyignore.txt` in `tmp-docker-images` and explicitly passed to Trivy.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `project_version` | string | true | — |

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.docker_quality }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 4 | 📥 Download tmp-docker-images | `actions/download-artifact@v8 · tmp-docker-images` | Default success gating | No |
| 5 | 🔍 Verify transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/docker"` | Default success gating | No |
| 6 | 📥 Import and verify Docker images | `node "$CI_RUNTIME/src/runtime.js" docker-import` | Default success gating | No |
| 7 | 💾 Restore Trivy cache | `actions/cache/restore@v6` | `${{ fromJSON(inputs.config).security.trivy.docker.enabled \|\| fromJSON(inputs.config).security.sbom.docker.enabled }}` | No |
| 8 | 🛡️ Setup Trivy | `$/ci/actions/setup-trivy` | `${{ fromJSON(inputs.config).security.trivy.docker.enabled \|\| fromJSON(inputs.config).security.sbom.docker.enabled }}` | No |
| 9 | 📋 Generate Docker SBOM with Trivy | `node "$CI_RUNTIME/src/runtime.js" docker-sbom` | `${{ steps.trivy_setup.outcome == 'success' }}` | No |
| 10 | 🛡️ Scan Docker SBOMs with Trivy | `node "$CI_RUNTIME/src/runtime.js" docker-scan` | `${{ !cancelled() && steps.trivy_setup.outcome == 'success' && fromJSON(inputs.config).security.trivy.docker.enabled }}` | No |
| 11 | 📦 Install Syft | `anchore/sbom-action/download-syft@v0.24.3` | `${{ !cancelled() && steps.trivy_setup.outcome == 'success' && fromJSON(inputs.config).security.sbom.docker.enabled }}` | No |
| 12 | 📋 Generate complementary Syft SBOM | `node "$CI_RUNTIME/src/runtime.js" docker-syft-sbom` | `${{ !cancelled() && steps.syft.outcome == 'success' }}` | No |
| 13 | 📤 Upload release-docker-quality | `actions/upload-artifact@v7 · release-docker-quality` | `${{ always() }}` | No |
| 14 | 💾 Save Trivy cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.trivy.outcome == 'success' && steps.trivy.outputs.cache-hit != 'true' }}` | No |
| 15 | 💽 Disk diagnostics | `$/ci/actions/disk` | `always()` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📥 Download tmp-docker-images | tmp-docker-images | ${{ runner.temp }}/ci-transfer/docker | — | — |
| 💾 Restore Trivy cache | ${{ runner.os }}-trivy-docker-${{ github.run_id }} | ${{ runner.temp }}/trivy | — | ${{ runner.os }}-trivy-docker-<br>${{ runner.os }}-trivy-<br> |
| 📤 Upload release-docker-quality | release-docker-quality | ${{ runner.temp }}/ci-reports | 7 | — |
| 💾 Save Trivy cache | ${{ steps.trivy.outputs.cache-primary-key }} | ${{ runner.temp }}/trivy | — | — |

### Shell commands

**🔍 Verify transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/docker"
```

**📥 Import and verify Docker images**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-import
```

**📋 Generate Docker SBOM with Trivy**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-sbom
```

**📋 Generate complementary Syft SBOM**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-syft-sbom
```

**🛡️ Scan Docker SBOMs with Trivy**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-scan
```

## `helm-build.yml`

Prepare chart files, package and render the packaged chart with default values. All configured charts are checked.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `build_number` | string | true | — |
| `project_version` | string | true | — |

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.helm_build }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | `${{ fromJSON(inputs.config).cleanup.helm_build }}` | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | ⚙️ Prepare Helm distribution | `$/ci/actions/prepare-distribution` | Default success gating | No |
| 6 | ⚙️ Setup Helm | `azure/setup-helm@v5` | Default success gating | No |
| 7 | 🔨 Package charts | `node "$CI_RUNTIME/src/runtime.js" helm-build` | Default success gating | No |
| 8 | 🔍 Generate transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/ci-transfer"` | Default success gating | No |
| 9 | 📤 Upload tmp-helm-charts | `actions/upload-artifact@v7 · tmp-helm-charts` | Default success gating | No |
| 10 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📤 Upload tmp-helm-charts | tmp-helm-charts | ${{ runner.temp }}/ci-transfer | 1 | — |

### Shell commands

**🔨 Package charts**

```bash
node "$CI_RUNTIME/src/runtime.js" helm-build
```

**🔍 Generate transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" write "$RUNNER_TEMP/ci-transfer"
```

## `helm-quality.yml`

Download packaged charts, lint and scan for misconfigurations. Helm lint fails fast; Trivy reports all configured scan targets if reached. The optional project `.trivyignore` is transferred unchanged as `trivyignore.txt` in `tmp-helm-charts` and explicitly passed to Trivy.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `project_version` | string | true | — |

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.helm_quality }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | `${{ fromJSON(inputs.config).cleanup.helm_quality }}` | No |
| 3 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 4 | 📥 Download tmp-helm-charts | `actions/download-artifact@v8 · tmp-helm-charts` | Default success gating | No |
| 5 | 🔍 Verify transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/helm"` | Default success gating | No |
| 6 | ⚙️ Setup Helm | `azure/setup-helm@v5` | Default success gating | No |
| 7 | 🔍 Lint Helm charts | `node "$CI_RUNTIME/src/runtime.js" helm-lint` | Default success gating | No |
| 8 | 🛡️ Setup Trivy | `$/ci/actions/setup-trivy` | `${{ fromJSON(inputs.config).security.trivy.helm.enabled }}` | No |
| 9 | 🛡️ Scan Helm charts with Trivy | `node "$CI_RUNTIME/src/runtime.js" helm-scan` | `${{ fromJSON(inputs.config).security.trivy.helm.enabled }}` | No |
| 10 | 📤 Upload release-helm-quality | `actions/upload-artifact@v7 · release-helm-quality` | `${{ always() }}` | No |
| 11 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📥 Download tmp-helm-charts | tmp-helm-charts | ${{ runner.temp }}/ci-transfer/helm | — | — |
| 📤 Upload release-helm-quality | release-helm-quality | ${{ runner.temp }}/ci-reports | 7 | — |

### Shell commands

**🔍 Verify transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/helm"
```

**🔍 Lint Helm charts**

```bash
node "$CI_RUNTIME/src/runtime.js" helm-lint
```

**🛡️ Scan Helm charts with Trivy**

```bash
node "$CI_RUNTIME/src/runtime.js" helm-scan
```

## `publish.yml`

Verify metadata and imported images, authenticate only here, push Docker then Helm, create or update GitHub release when enabled. No rollback of confirmed registry pushes.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `config` | string | true | — |
| `project_version` | string | true | — |
| `docker_enabled` | string | true | — |
| `helm_enabled` | string | true | — |
| `release_enabled` | string | true | — |
| `aws_region` | string | true | — |
| `ecr_url` | string | false | — |
| `cosign_kms_key` | string | false | — |

Secrets: `AWS_ACCESS_KEY_ID` (optional), `AWS_SECRET_ACCESS_KEY` (optional).

Outputs: `registry_published`.

Includes the common Slack retry interface described above.

Runner: `${{ fromJSON(inputs.config).runners.publish }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | 💽 Disk diagnostics | `$/ci/actions/disk` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | 📥 Download build metadata | `actions/download-artifact@v8 · build-metadata` | Default success gating | No |
| 6 | 🔍 Verify build metadata | `node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/ci-transfer/reports/build-metadata/build-metadata.json"` | Default success gating | No |
| 7 | 📥 Download tmp-docker-images | `actions/download-artifact@v8 · tmp-docker-images` | `${{ inputs.publish_enabled == 'true' && inputs.docker_enabled == 'true' }}` | No |
| 8 | 🔍 Verify Docker transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/docker"` | `${{ inputs.publish_enabled == 'true' && inputs.docker_enabled == 'true' }}` | No |
| 9 | 📥 Import Docker images | `node "$CI_RUNTIME/src/runtime.js" docker-import` | `${{ inputs.publish_enabled == 'true' && inputs.docker_enabled == 'true' }}` | No |
| 10 | 📥 Download tmp-helm-charts | `actions/download-artifact@v8 · tmp-helm-charts` | `${{ inputs.publish_enabled == 'true' && inputs.helm_enabled == 'true' }}` | No |
| 11 | 🔍 Verify Helm transfer checksums | `bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/helm"` | `${{ inputs.publish_enabled == 'true' && inputs.helm_enabled == 'true' }}` | No |
| 12 | ⚙️ Setup Helm | `azure/setup-helm@v5` | `inputs.publish_enabled == 'true' && inputs.helm_enabled == 'true'` | No |
| 13 | 🔍 Validate registry configuration | `node "$CI_RUNTIME/src/runtime.js" registry-config` | `${{ inputs.publish_enabled == 'true' }}` | No |
| 14 | 📥 Download Docker SBOM reports | `actions/download-artifact@v8 · release-docker-quality` | `${{ steps.registry.outputs.docker == 'true' && (fromJSON(inputs.config).security.sbom.docker.enabled \|\| fromJSON(inputs.config).security.trivy.docker.enabled) }}` | No |
| 15 | 📦 Install Cosign | `sigstore/cosign-installer@v4.1.2` | `${{ steps.registry.outputs.docker == 'true' && inputs.cosign_kms_key != '' }}` | No |
| 16 | 🔐 Configure AWS credentials | `aws-actions/configure-aws-credentials@v6.3.0` | `${{ steps.registry.outputs.docker == 'true' \|\| steps.registry.outputs.helm == 'true' }}` | No |
| 17 | 🔐 Log in to Docker registry | `aws ecr get-login-password --region "$AWS_REGION" \| docker login --username AWS --password-stdin "$ECR_URL"` | `${{ steps.registry.outputs.docker == 'true' }}` | No |
| 18 | 🚀 Publish Docker images | `node "$CI_RUNTIME/src/runtime.js" publish-docker` | `${{ steps.registry.outputs.docker == 'true' }}` | No |
| 19 | 🔐 Sign published Docker digests | `node "$CI_RUNTIME/src/runtime.js" sign-docker` | `${{ steps.registry.outputs.docker == 'true' && inputs.cosign_kms_key != '' }}` | No |
| 20 | 🔐 Log in to Helm registry | `aws ecr get-login-password --region "$AWS_REGION" \| helm registry login --username AWS --password-stdin "$ECR_URL"` | `${{ steps.registry.outputs.helm == 'true' }}` | No |
| 21 | 🚀 Publish Helm charts | `node "$CI_RUNTIME/src/runtime.js" publish-helm` | `${{ steps.registry.outputs.helm == 'true' }}` | No |
| 22 | 📋 Generate publication provenance record | `node "$CI_RUNTIME/src/runtime.js" publication-checksums` | `${{ always() && (steps.registry.outputs.docker == 'true' \|\| steps.registry.outputs.helm == 'true') }}` | No |
| 23 | 📤 Upload release-publication | `actions/upload-artifact@v7 · release-publication` | `${{ always() && (steps.registry.outputs.docker == 'true' \|\| steps.registry.outputs.helm == 'true') }}` | No |
| 24 | 📥 Download release reports | `actions/download-artifact@v8` | `${{ inputs.release_enabled == 'true' \|\| inputs.evidence_enabled == 'true' }}` | No |
| 25 | 📥 Download release evidence test reports | `actions/download-artifact@v8` | `${{ inputs.evidence_enabled == 'true' }}` | Yes |
| 26 | 📋 Generate release evidence | `python3 "$CI_RUNTIME/src/release-evidence.py"` | `${{ inputs.evidence_enabled == 'true' }}` | No |
| 27 | 📤 Upload release evidence archive | `actions/upload-artifact@v7 · ci-evidence-${{ github.run_id }}-${{ github.run_attempt }}` | `${{ inputs.evidence_enabled == 'true' }}` | No |
| 28 | 🚀 Create GitHub release | `node "$CI_RUNTIME/src/runtime.js" release` | `${{ inputs.release_enabled == 'true' }}` | No |
| 29 | 📊 Publication summary | `describe() {` (see workflow for complete script) | `${{ always() }}` | Yes |
| 30 | 💽 Disk diagnostics on failure | `$/ci/actions/disk` | `${{ failure() }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 📥 Download build metadata | build-metadata | ${{ runner.temp }}/ci-transfer/reports/build-metadata | — | — |
| 📥 Download tmp-docker-images | tmp-docker-images | ${{ runner.temp }}/ci-transfer/docker | — | — |
| 📥 Download tmp-helm-charts | tmp-helm-charts | ${{ runner.temp }}/ci-transfer/helm | — | — |
| 📥 Download Docker SBOM reports | release-docker-quality | ${{ runner.temp }}/docker-quality | — | — |
| 📤 Upload release-publication | release-publication | ${{ runner.temp }}/ci-reports/publication | 7 | — |
| 📥 Download release reports | release-* | ${{ runner.temp }}/ci-transfer/reports | — | — |

### Shell commands

**🔍 Verify build metadata**

```bash
node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/ci-transfer/reports/build-metadata/build-metadata.json"
```

**🔍 Verify Docker transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/docker"
```

**📥 Import Docker images**

```bash
node "$CI_RUNTIME/src/runtime.js" docker-import
```

**🔍 Verify Helm transfer checksums**

```bash
bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/ci-transfer/helm"
```

**🔍 Validate registry configuration**

```bash
node "$CI_RUNTIME/src/runtime.js" registry-config
```

**🔐 Log in to Docker registry**

```bash
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$ECR_URL"
```

**🚀 Publish Docker images**

```bash
node "$CI_RUNTIME/src/runtime.js" publish-docker
```

**🔐 Sign published Docker digests**

```bash
node "$CI_RUNTIME/src/runtime.js" sign-docker
```

**🔐 Log in to Helm registry**

```bash
aws ecr get-login-password --region "$AWS_REGION" | helm registry login --username AWS --password-stdin "$ECR_URL"
```

**🚀 Publish Helm charts**

```bash
node "$CI_RUNTIME/src/runtime.js" publish-helm
```

**📋 Generate publication provenance record**

```bash
node "$CI_RUNTIME/src/runtime.js" publication-checksums
```

**🚀 Create GitHub release**

```bash
node "$CI_RUNTIME/src/runtime.js" release
```

**📊 Publication summary**

```bash
describe() {
  if [[ "$1" != true ]]; then echo 'Not requested'; else echo "${2:-not reached}"; fi
}
{
  printf '## Publication\n\n- AWS authentication: %s\n' "${AWS_RESULT:-not reached}"
  printf -- '- Docker: %s\n' "$(describe "$DOCKER_ENABLED" "$DOCKER_RESULT")"
  printf -- '- Docker signatures: %s\n' "$(describe "$SIGN_ENABLED" "$SIGN_RESULT")"
  printf -- '- Helm: %s\n' "$(describe "$HELM_ENABLED" "$HELM_RESULT")"
  printf -- '- GitHub release: %s\n' "$(describe "$RELEASE_ENABLED" "$RELEASE_RESULT")"
  if [[ "$DOCKER_RESULT" == failure || "$SIGN_RESULT" == failure || "$HELM_RESULT" == failure || "$RELEASE_RESULT" == failure ]]; then
    echo '⚠️ Publication may be partial. Confirmed pushes are listed in the individual step summaries; published artifacts are not rolled back.'
  fi
} | tee -a "$GITHUB_STEP_SUMMARY"
```

## `finalize.yml`

Always attempt summary and notification; clean temporary artifacts only after overall success. No detailed finding transport across jobs.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `cancelled` | boolean | false | false |
| `results` | string | true | — |
| `slack_message_ts` | string | true | — |
| `release_enabled` | string | true | — |
| `project_version` | string | true | — |
| `slack_channel_id_ci` | string | true | — |
| `slack_channel_id_ci_release` | string | true | — |

Secrets: `SLACK_BOT_TOKEN` (required).

Includes the common Slack retry interface described above.

Runner: `ubuntu-26.04`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 💬 Notify Slack · Retry started | `$/ci/actions/slack-retry` | Partial retry with original message identity, not cancelled | Yes |
| 2 | ⚙️ Initialize CI runtime | `$/ci` | `${{ always() }}` | No |
| 3 | 🏷️ Report CI metrics & publish eligible badges | `node "$CI_RUNTIME/src/badges.js"` | Optional, all refs for reporting; SVG publication on exact main/develop branches only | Yes |
| 4 | 💬 Finalize & notify Slack | `node "$CI_RUNTIME/src/finalize.js"` | `${{ always() }}` | No |

### Artifact and cache paths

No explicit artifact or cache action in this job.

### Shell commands

**💬 Finalize & notify Slack**

```bash
node "$CI_RUNTIME/src/finalize.js"
```

## `java-microservice-release-default.yml`

Prepare Maven release locally, validate changelog, update branches and annotated tag; atomic push only outside dry run.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `runner` | string | false | ubuntu-26.04 |
| `config_file` | string | true | — |
| `source_branch` | string | false | develop |
| `destination_branch` | string | false | main |
| `destination_version` | string | false |  |
| `source_version` | string | false |  |
| `dry_run` | boolean | false | true |
| `github_app_id` | string | false | `287702` |

Secrets: `BRUXLESS_GH_APP_KEY` (required).

Runner: `${{ inputs.runner }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 🔍 Validate branches | `for branch in "$SOURCE_BRANCH" "$DESTINATION_BRANCH"` (see workflow for complete script) | Default success gating | No |
| 2 | 🔐 Retrieve GitHub App token | `getsentry/action-github-app-token@v3` | Default success gating | No |
| 3 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 4 | ⚙️ Initialize CI runtime | `$/ci` | Default success gating | No |
| 5 | 📦 Install configuration dependencies | `if [[ -f "$CI_RUNTIME/package-lock.json" ]]` (see workflow for complete script) | Default success gating | No |
| 6 | ⚙️ Read configuration | `node "$CI_RUNTIME/src/init.js"` | Default success gating | No |
| 7 | ☕ Setup Java | `actions/setup-java@v6.3.0` | Default success gating | No |
| 8 | 💾 Restore Maven cache | `actions/cache/restore@v6` | Default success gating | No |
| 9 | 🏷️ Prepare release | `bash "$CI_RUNTIME/src/release.sh"` | Default success gating | No |
| 10 | 🚀 Push release | `git push --atomic origin \` | `${{ !inputs.dry_run }}` | No |
| 11 | 📊 Release summary | `if [[ "$PREPARE_RESULT" != success ]]` (see workflow for complete script) | `${{ always() }}` | Yes |
| 12 | 💾 Save Maven cache | `actions/cache/save@v6` | `${{ !cancelled() && steps.maven.outcome == 'success' && steps.maven.outputs.cache-hit != 'true' }}` | No |

### Artifact and cache paths

| Step | Name / key | Path | Retention (days) | Restore prefixes |
| --- | --- | --- | --- | --- |
| 💾 Restore Maven cache | ${{ runner.os }}-maven-release-${{ hashFiles('**/pom.xml') }} | ~/.m2/repository | — | ${{ runner.os }}-maven-release-<br>${{ runner.os }}-maven-build-<br>${{ runner.os }}-maven-<br> |
| 💾 Save Maven cache | ${{ steps.maven.outputs.cache-primary-key }} | ~/.m2/repository | — | — |

### Shell commands

**🔍 Validate branches**

```bash
for branch in "$SOURCE_BRANCH" "$DESTINATION_BRANCH"; do
  [[ "$branch" != -* ]]
  git check-ref-format "refs/heads/$branch"
done
[[ "$SOURCE_BRANCH" != "$DESTINATION_BRANCH" ]]
```

**📦 Install configuration dependencies**

```bash
if [[ -f "$CI_RUNTIME/package-lock.json" ]]; then
  npm ci --prefix "$CI_RUNTIME" --omit=dev --ignore-scripts
else
  echo '::warning::CI runtime lockfile missing; generate and commit ci/package-lock.json'
  npm install --prefix "$CI_RUNTIME" --omit=dev --ignore-scripts
fi
```

**⚙️ Read configuration**

```bash
node "$CI_RUNTIME/src/init.js"
```

**🏷️ Prepare release**

```bash
bash "$CI_RUNTIME/src/release.sh"
```

**🚀 Push release**

```bash
git push --atomic origin \
  "refs/heads/$DESTINATION_BRANCH" \
  "refs/heads/$SOURCE_BRANCH" \
  "refs/tags/$RELEASE_VERSION"
```

**📊 Release summary**

```bash
if [[ "$PREPARE_RESULT" != success ]]; then
  printf '## Release\n\n- Preparation: %s\n- Remote push: %s\n' "${PREPARE_RESULT:-not reached}" "${PUSH_RESULT:-not reached}" | tee -a "$GITHUB_STEP_SUMMARY"
  exit 0
fi
# Keep Markdown backticks literal in the summary.
# shellcheck disable=SC2016
printf '## Release\n\n- Release version: `%s`\n- Next version: `%s`\n- Dry run: `%s`\n- Push: `%s`\n' \
  "$RELEASE_VERSION" "$NEXT_VERSION" "$DRY_RUN" "$PUSH_RESULT" >> "$GITHUB_STEP_SUMMARY"
# Keep Markdown backticks literal in the summary.
# shellcheck disable=SC2016
printf '\n- Source: `%s`\n- Destination: `%s`\n- Tag: `%s`\n' "$SOURCE_BRANCH" "$DESTINATION_BRANCH" "$RELEASE_VERSION" >> "$GITHUB_STEP_SUMMARY"
if [[ "$DRY_RUN" == true ]]; then
  echo '✅ Dry run completed; no remote push.' | tee -a "$GITHUB_STEP_SUMMARY"
elif [[ "$PUSH_RESULT" == success ]]; then
  echo '✅ Branches and release tag pushed.' | tee -a "$GITHUB_STEP_SUMMARY"
else
  echo '❌ Release prepared, but remote push did not succeed.' | tee -a "$GITHUB_STEP_SUMMARY"
fi
```

## `js-web-release-default.yml`

Prepare npm release locally with package and lockfile version updates; atomic push only outside dry run.

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `runner` | string | false | ubuntu-26.04 |
| `node_version` | string | false | 24 |
| `source_branch` | string | false | develop |
| `destination_branch` | string | false | main |
| `destination_version` | string | false |  |
| `source_version` | string | false |  |
| `dry_run` | boolean | false | true |
| `github_app_id` | string | false | `287702` |

Secrets: `BRUXLESS_GH_APP_KEY` (required).

Runner: `${{ inputs.runner }}`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 🔍 Validate branches | `for branch in "$SOURCE_BRANCH" "$DESTINATION_BRANCH"` (see workflow for complete script) | Default success gating | No |
| 2 | 🔐 Retrieve GitHub App token | `getsentry/action-github-app-token@v3` | Default success gating | No |
| 3 | 📥 Checkout | `actions/checkout@v7` | Default success gating | No |
| 4 | 🟢 Setup Node.js | `actions/setup-node@v7` | Default success gating | No |
| 5 | 🏷️ Prepare release | `set -euo pipefail` | Default success gating | No |
| 6 | 🚀 Push release | `git push --atomic origin \` | `${{ !inputs.dry_run }}` | No |
| 7 | 📊 Release summary | `if [[ "$PREPARE_RESULT" != success ]]` (see workflow for complete script) | `${{ always() }}` | Yes |

### Artifact and cache paths

No explicit artifact or cache action in this job.

### Shell commands

**🔍 Validate branches**

```bash
for branch in "$SOURCE_BRANCH" "$DESTINATION_BRANCH"; do
  [[ "$branch" != -* ]]
  git check-ref-format "refs/heads/$branch"
done
[[ "$SOURCE_BRANCH" != "$DESTINATION_BRANCH" ]]
```

**🏷️ Prepare release**

```bash
set -euo pipefail

version() {
  node -p 'require("./package.json").version'
}

set_version() {
  # Keep the package manifest and lockfile synchronized without lifecycle scripts.
  npm version "$1" --no-git-tag-version --ignore-scripts --allow-same-version
  [[ "$(version)" == "$1" ]]
}

commit_version() {
  local value="$1"
  if [[ -f README.md ]]; then
    sed -i "s|^> version.*|> version: $value|g" README.md
  fi
  git add -u
  if ! git diff --cached --quiet; then
    git commit -m "Updating to version '$value'"
  fi
}

git config user.name bruxless-actions
git config user.email github-actions@bruxless.com

git switch -C "$DESTINATION_BRANCH" "refs/remotes/origin/$DESTINATION_BRANCH"
git merge --no-ff --no-edit "refs/remotes/origin/$SOURCE_BRANCH"
[[ -f package.json && -f package-lock.json ]]

# Stable release versions must be compatible with Docker tags and Helm charts.
current_version=$(version)
release_version=${DESTINATION_VERSION:-${current_version%%[-+]*}}
core='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
[[ "$release_version" =~ ^${core}$ ]]
git check-ref-format "refs/tags/$release_version"
if git show-ref --verify --quiet "refs/tags/$release_version"; then
  echo "Release tag already exists: $release_version" >&2
  exit 1
fi
grep -Fq -- "[$release_version]" CHANGELOG.md || { echo 'CHANGELOG should be updated' >&2; exit 1; }
set_version "$release_version"
commit_version "$release_version"
git tag -a -m "tag version '$release_version'" -- "$release_version"

git switch -C "$SOURCE_BRANCH" "refs/remotes/origin/$SOURCE_BRANCH"
git merge --no-ff --no-edit "refs/heads/$DESTINATION_BRANCH"

# Default to the next patch development version.
next_version="$SOURCE_VERSION"
if [[ -z "$next_version" ]]; then
  # Keep JavaScript template interpolation literal for Node.js.
  # shellcheck disable=SC2016
  next_version=$(node -e 'const [major, minor, patch] = process.argv[1].split("."); console.log(`${major}.${minor}.${BigInt(patch) + 1n}-SNAPSHOT`)' "$release_version")
fi
[[ "$next_version" =~ ^${core}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$ ]]
[[ "$next_version" != "$release_version" ]]
set_version "$next_version"
commit_version "$next_version"

printf 'destination_version=%s\nsource_version=%s\n' "$release_version" "$next_version" >> "$GITHUB_OUTPUT"
```

**🚀 Push release**

```bash
git push --atomic origin \
  "refs/heads/$DESTINATION_BRANCH" \
  "refs/heads/$SOURCE_BRANCH" \
  "refs/tags/$RELEASE_VERSION"
```

**📊 Release summary**

```bash
if [[ "$PREPARE_RESULT" != success ]]; then
  printf '## Release\n\n- Preparation: %s\n- Remote push: %s\n' "${PREPARE_RESULT:-not reached}" "${PUSH_RESULT:-not reached}" | tee -a "$GITHUB_STEP_SUMMARY"
  exit 0
fi
# Keep Markdown backticks literal in the summary.
# shellcheck disable=SC2016
printf '## Release\n\n- Release version: `%s`\n- Next version: `%s`\n- Dry run: `%s`\n- Push: `%s`\n' \
  "$RELEASE_VERSION" "$NEXT_VERSION" "$DRY_RUN" "$PUSH_RESULT" >> "$GITHUB_STEP_SUMMARY"
# Keep Markdown backticks literal in the summary.
# shellcheck disable=SC2016
printf '\n- Source: `%s`\n- Destination: `%s`\n- Tag: `%s`\n' "$SOURCE_BRANCH" "$DESTINATION_BRANCH" "$RELEASE_VERSION" >> "$GITHUB_STEP_SUMMARY"
if [[ "$DRY_RUN" == true ]]; then
  echo '✅ Dry run completed; no remote push.' | tee -a "$GITHUB_STEP_SUMMARY"
elif [[ "$PUSH_RESULT" == success ]]; then
  echo '✅ Branches and release tag pushed.' | tee -a "$GITHUB_STEP_SUMMARY"
else
  echo '❌ Release prepared, but remote push did not succeed.' | tee -a "$GITHUB_STEP_SUMMARY"
fi
```

## `tests.yml`

Framework validation: installs runtime/test dependencies and checks shell syntax and Vitest tests.

Runner: `ubuntu-26.04`.

| # | Step | Action / command entry | Condition | Non-blocking step |
| --- | --- | --- | --- | --- |
| 1 | 📥 Checkout repository | `actions/checkout@v7` | Default success gating | No |
| 2 | 📦 Install actionlint and ShellCheck | `work=$(mktemp -d)` | Default success gating | No |
| 3 | 🔍 Validate workflows and shell scripts | `bash lint-workflows.sh` | Default success gating | No |
| 4 | 📦 Install runtime dependencies | `if [[ -f ../ci/package-lock.json ]]` (see workflow for complete script) | Default success gating | No |
| 5 | 📦 Install test dependencies | `if [[ -f package-lock.json ]]` (see workflow for complete script) | Default success gating | No |
| 6 | 🔍 Validate Bash syntax | `while IFS= read -r -d '' script` (see workflow for complete script) | Default success gating | No |
| 7 | 🧪 Run unit and workflow validation tests | `npm test` | Default success gating | No |

### Artifact and cache paths

No explicit artifact or cache action in this job.

### Shell commands

**📦 Install actionlint and ShellCheck**

```bash
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
archive="actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"
checksums="actionlint_${ACTIONLINT_VERSION}_checksums.txt"
base="https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}"
curl --fail --location --silent --show-error --retry 3 -O "$base/$archive"
curl --fail --location --silent --show-error --retry 3 -O "$base/$checksums"
grep -F " $archive" "$checksums" | sha256sum --strict --check
mkdir -p "$RUNNER_TEMP/actionlint-bin"
tar -xzf "$archive" -C "$RUNNER_TEMP/actionlint-bin" actionlint
echo "$RUNNER_TEMP/actionlint-bin" >> "$GITHUB_PATH"
if ! command -v shellcheck >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y shellcheck
fi
```

**🔍 Validate workflows and shell scripts**

```bash
bash lint-workflows.sh
```

**📦 Install runtime dependencies**

```bash
if [[ -f ../ci/package-lock.json ]]; then
  npm ci --prefix ../ci --omit=dev --ignore-scripts
else
  echo '::warning::Missing ci/package-lock.json'
  npm install --prefix ../ci --omit=dev --ignore-scripts
fi
```

**📦 Install test dependencies**

```bash
if [[ -f package-lock.json ]]; then
  npm ci --ignore-scripts
else
  echo '::warning::Missing test/package-lock.json'
  npm install --ignore-scripts
fi
```

**🔍 Validate Bash syntax**

```bash
while IFS= read -r -d '' script; do
  bash -n "$script"
done < <(find ../ci -name '*.sh' -print0)
```

**🧪 Run unit and workflow validation tests**

```bash
npm test
```

## Shared composite actions

### `ci/action.yml`

```yaml
name: Locate CI runtime
description: Expose the shared runtime from the same workflow revision
runs:
  using: composite
  steps:
    - name: ⚙️ Initialize CI runtime
      shell: bash
      run: echo "CI_RUNTIME=$RUNTIME_PATH" >> "$GITHUB_ENV"
      env:
        RUNTIME_PATH: ${{ github.action_path }}
```

### `ci/actions/disk/action.yml`

```yaml
name: Disk diagnostics and cleanup
description: Remove unused SDKs without deleting Docker action images
inputs:
  cleanup:
    description: Remove unused SDKs
    default: 'false'
runs:
  using: composite
  steps:
    - name: 💽 Disk diagnostics and cleanup
      shell: bash
      env:
        CLEANUP: ${{ inputs.cleanup }}
        RUNNER_ENVIRONMENT: ${{ runner.environment }}
      run: |
        echo "Disk usage before cleanup (SDK cleanup requested: $CLEANUP)"
        df -h /
        if [[ "$CLEANUP" == true && "$RUNNER_ENVIRONMENT" == github-hosted ]]; then
          before=$(df -Pk / | awk 'NR==2 {print $4}')
          start=$SECONDS
          sudo rm -rf /usr/local/lib/android /usr/share/dotnet
          echo "Disk usage after cleanup:"
          df -h /
          after=$(df -Pk / | awk 'NR==2 {print $4}')
          awk -v before="$before" -v after="$after" -v duration="$((SECONDS - start))" 'BEGIN {printf "Available space: %.1f -> %.1f GiB; change: %+.1f GiB; duration: %ss\n", before/1048576, after/1048576, (after-before)/1048576, duration}'
        elif [[ "$CLEANUP" == true ]]; then
          echo "Skipping SDK cleanup on self-hosted runner"
        fi
        if command -v docker >/dev/null 2>&1; then
          docker system df || echo "Docker disk diagnostics unavailable" >&2
        else
          echo "Docker CLI unavailable; skipping Docker disk diagnostics"
        fi
```

### `ci/actions/setup-trivy/action.yml`

```yaml
name: Setup Trivy
description: Install a pinned and checksum-verified Trivy release on Linux x64
runs:
  using: composite
  steps:
    - name: 📦 Install Trivy
      shell: bash
      env:
        TRIVY_VERSION: '0.77.0'
        TRIVY_SHA256: 'c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6'
      run: |
        set -euo pipefail

        # Download the official release directly rather than using the installer script.
        [[ "$RUNNER_OS" == Linux && "$RUNNER_ARCH" == X64 ]]
        bin_dir="$RUNNER_TEMP/trivy-bin"
        mkdir -p "$bin_dir"
        archive=$(mktemp)
        trap 'rm -f "$archive"' EXIT

        curl --fail --location --show-error --silent --retry 3 \
          "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" \
          --output "$archive"

        printf '%s  %s\n' "$TRIVY_SHA256" "$archive" | sha256sum --check
        tar -xzf "$archive" -C "$bin_dir" trivy
        "$bin_dir/trivy" --version
        echo "$bin_dir" >> "$GITHUB_PATH"
```

### `ci/actions/prepare-distribution/action.yml`

```yaml
name: Prepare distribution
description: Restore verified build outputs and prepare Docker or Helm resources
inputs:
  target:
    description: Distribution target (docker or helm)
    required: true
runs:
  using: composite
  steps:
    - name: 📥 Download build outputs
      uses: actions/download-artifact@v8
      with:
        name: tmp-build
        path: ${{ runner.temp }}/build
    - name: 🔍 Verify transfer checksums
      shell: bash
      run: bash "$CI_RUNTIME/src/transfer-checksums.sh" verify "$RUNNER_TEMP/build"
    - name: 🔍 Verify build metadata
      shell: bash
      run: |
        node "$CI_RUNTIME/src/metadata.js" verify "$RUNNER_TEMP/build/build-metadata.json"
    - name: ⚙️ Prepare distribution with Maven
      if: ${{ fromJSON(env.CI_CONFIG).preparation.mode == 'maven' }}
      uses: $/ci/builders/maven/prepare
      with:
        target: ${{ inputs.target }}
    - name: 📥 Restore build outputs
      if: ${{ fromJSON(env.CI_CONFIG).preparation.mode == 'templates' || fromJSON(env.CI_CONFIG).preparation.mode == 'none' }}
      shell: bash
      run: tar -xf "$RUNNER_TEMP/build/workspace.tar"
    - name: 🔨 Render distribution templates
      if: ${{ fromJSON(env.CI_CONFIG).preparation.mode == 'templates' }}
      shell: bash
      env:
        PREPARE_TARGET: ${{ inputs.target }}
      run: node "$CI_RUNTIME/src/templates.js" "$PREPARE_TARGET"
```

### `ci/builders/maven/prepare/action.yml`

```yaml
name: Prepare Maven distribution
description: Prepare Docker or Helm resources using Maven
inputs:
  target:
    description: Distribution target (docker or helm)
    required: true
runs:
  using: composite
  steps:
    - name: ☕ Setup Java
      uses: actions/setup-java@v6.3.0
      with:
        java-version: ${{ fromJSON(env.CI_CONFIG).maven.java_version }}
        distribution: ${{ fromJSON(env.CI_CONFIG).maven.java_distribution }}
    - name: 💾 Restore Maven cache
      uses: actions/cache/restore@v6
      id: maven
      with:
        path: ~/.m2/repository
        key: ${{ runner.os }}-maven-${{ inputs.target }}-${{ hashFiles('**/pom.xml') }}
        restore-keys: |
          ${{ runner.os }}-maven-${{ inputs.target }}-
          ${{ runner.os }}-maven-
    # Restore the exact Maven version and generated resources from the build job.
    - name: 📥 Restore Maven build
      shell: bash
      run: |
        tar -xf "$RUNNER_TEMP/build/workspace.tar"
        if [[ -f "$RUNNER_TEMP/build/reactor.tar" ]]; then
          mkdir -p ~/.m2/repository
          tar -xf "$RUNNER_TEMP/build/reactor.tar" -C ~/.m2/repository
        fi

    # Generate resources using the selected Maven profile.
    - name: ⚙️ Prepare Maven resources
      env:
        POM_FILE: ${{ fromJSON(env.CI_CONFIG).maven.pom_file }}
        PREPARE_TARGET: ${{ inputs.target }}
      shell: bash
      run: |
        mvn -B process-resources "-Pci,$PREPARE_TARGET" -DskipTests "-Dfull.build.number=$BUILD_NUMBER" --file "$POM_FILE"

    - name: 💾 Save Maven cache
      uses: actions/cache/save@v6
      if: ${{ !cancelled() && steps.maven.outcome == 'success' && steps.maven.outputs.cache-hit != 'true' }}
      with:
        path: ~/.m2/repository
        key: ${{ steps.maven.outputs.cache-primary-key }}
```

## Legacy QA

`js-qa-ci-default.yml` is retained unchanged and is not part of the Maven/npm nine-job contract. Its inputs and execution behavior should be maintained separately.

## Integrity and optional attestation

`ci/src/transfer-checksums.sh` writes a sorted `SHA256SUMS` for every transfer file and verifies both file names and contents before use. `prepare-distribution` verifies `tmp-build` before extraction; each Quality consumer and Publish verifies its own downloaded transfer. The `.trivyignore` transfer is covered too. A missing manifest requires a fresh complete build.

`attest-publication.yml` is an optional additional caller job, not part of the nine-job CI graph. It downloads `release-publication`, checks the subject list against the publication record, then invokes `actions/attest` with `subject-checksums`. It requires `contents: read`, `actions: read`, `id-token: write` and `attestations: write`. It does not push attestations into ECR. See the example caller and operations guide.

The CI orchestrators cancel superseded runs only on non-publishing branches. Main, release and develop (including slash descendants) use a separate concurrency group per run, so neither running nor queued builds are replaced by this policy.

## Private CI badge metrics

Builder Build exposes `test_metrics` from JUnit XML. Builder Quality exposes Sonar metrics, lint status and Trivy aggregate results; Docker Build exposes Hadolint status, and Docker/Helm Quality expose Trivy results. Finalize consumes these job outputs before cleanup, without downloading diagnostic artifacts or running tools again. See [Private CI badges](badges.md).

## Optional release evidence

For a selected successful branch, Publish downloads the existing test-report artifact, generates the evidence ZIP after any requested publication records are available, uploads an artifact copy and attaches it to the GitHub Release only when one is scheduled. On non-publishing branches the evidence-only job skips registry setup, image/chart transfer, and GitHub Release creation. See [Release evidence](release-evidence.md) for scope and retention.
