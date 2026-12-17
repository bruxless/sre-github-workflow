# Configuration and consumer reference

[Back to README](../README.md) · [Workflow reference](workflows.md) · [Operations](operations.md)

**Scope:** the 2.0.0 stabilization candidate, branch reference `v2`, configuration schema version 1. This is a source-derived reference, not a certification of a live GitHub run.

## 1. Consumer setup

The project owns its caller workflows, CI configuration, POM or npm scripts, Dockerfiles and charts. The central repository owns orchestration, default policy, reusable jobs and scripts. Copy the appropriate example, adapt the project identifiers and paths, configure secrets, then run a non-publishing branch before testing publication.

### Maven caller: `java-microservice-ci-default.yml`

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `project_name` | string | false | — (deprecated compatibility label) |
| `config_file` | string | true | — |
| `slack_channel_id_ci` | string | false | — |
| `slack_channel_id_ci_release` | string | false | — |
| `sonar_organization` | string | false | — |
| `sonar_host_url` | string | false | — |
| `sonar_project_key` | string | false | — |
| `aws_region` | string | false | — |
| `ecr_url` | string | false | — |
| `cosign_kms_key` | string | false | — |
| `influxdb_url` | string | false | — |
| `influxdb_instance_id` | string | false | — |

| Secret | Required |
| --- | --- |
| `SLACK_BOT_TOKEN` | false |
| `SONAR_TOKEN` | false |
| `AWS_ACCESS_KEY_ID` | false |
| `AWS_SECRET_ACCESS_KEY` | false |
| `INFLUXDB_TOKEN` | false |

### npm caller: `js-web-ci-default.yml`

| Input | Type | Required | Default |
| --- | --- | --- | --- |
| `project_name` | string | false | — (deprecated compatibility label) |
| `config_file` | string | true | — |
| `slack_channel_id_ci` | string | false | — |
| `slack_channel_id_ci_release` | string | false | — |
| `sonar_organization` | string | false | — |
| `sonar_host_url` | string | false | — |
| `sonar_project_key` | string | false | — |
| `aws_region` | string | false | — |
| `ecr_url` | string | false | — |
| `cosign_kms_key` | string | false | — |
| `influxdb_url` | string | false | — |
| `influxdb_instance_id` | string | false | — |

| Secret | Required |
| --- | --- |
| `SLACK_BOT_TOKEN` | false |
| `SONAR_TOKEN` | false |
| `AWS_ACCESS_KEY_ID` | false |
| `AWS_SECRET_ACCESS_KEY` | false |
| `INFLUXDB_TOKEN` | false |

`project_name` is an optional deprecated compatibility label; the effective artifact metadata comes from the actual POM or package.json. Existing callers can keep passing it. No external service secret is required by the caller interface itself. Sonar and AWS parameters/secrets are checked when the relevant operation is requested. Nested workflows receive only the secrets they need. The caller grants `contents: write` and `actions: write`; jobs restrict these where applicable. Do not put credentials in the YAML configuration.

### Configuration ownership and precedence

| Source | Responsibility |
| --- | --- |
| `ci-config.yaml` | Versioned project policy: builder, quality and security checks, runners, reporting, evidence and artifact paths. |
| GitHub Actions Variables | Non-secret external service connection settings shared by repositories or scoped to one repository. |
| GitHub Actions Secrets | Credentials, explicitly passed to the workflow and only to jobs that need them. |
| Public workflow inputs | Configuration path, explicit connection overrides and release operation parameters. |
| Internal environment variables | Transport to a script or CLI; not an additional user-configurable policy layer. |

For the integration settings below, resolution is **nonempty explicit input → GitHub Actions variable → default**. The project configuration schema does not accept connection settings or secrets.

| Workflow input | GitHub variable | Fallback |
| --- | --- | --- |
| `slack_channel_id_ci` | `SLACK_CHANNEL_ID_CI` | None |
| `slack_channel_id_ci_release` | `SLACK_CHANNEL_ID_CI_RELEASE` | None |
| `sonar_organization` | `SONAR_ORGANIZATION` | None |
| `sonar_host_url` | `SONAR_HOST_URL` | `https://sonarcloud.io` |
| `aws_region` | `AWS_REGION` | `eu-west-1` |
| `ecr_url` | `AWS_ECR_URL` | None |
| `influxdb_url` | `INFLUXDB_URL` | None |
| `influxdb_instance_id` | `INFLUXDB_INSTANCE_ID` | None |

Configure these in GitHub Settings → Secrets and variables → Actions → Variables and grant relevant organization variables to the consuming repositories. Keep `sonar_project_key` explicit and project-specific; `cosign_kms_key` remains explicitly opt-in. Existing explicit callers remain compatible.

`SONAR_TOKEN`, organization and project key are required at scan time only when Sonar is enabled. AWS credentials and ECR URL are required only when Publish runs with at least one publishable image or chart. A Maven-only project can create a GitHub release without AWS. Slack is optional: without its token or the destination channel, notifications for that destination are skipped; CI reporting and cleanup still execute. Grafana export is optional and warns when enabled but connection settings or its token are missing.

The optional `cosign_kms_key` input accepts an `awskms://` URI. Leave it empty for ordinary publication. See [Operations](operations.md#integrity-provenance-and-optional-signing) for prerequisites and the optional separate attestation job.

## 2. Merge and validation rules

Common defaults → selected builder defaults → project overrides → per-item defaults → strict schema validation → runner inheritance. Nested objects merge recursively; arrays replace, scalar values and explicit false override. `builder` and `preparation` are injected by the framework and rejected in user YAML. Unknown keys, inactive builder sections and duplicate image/chart names fail validation. `config_file` must resolve to a regular file inside the checkout, including symlink resolution. Item paths are workspace-relative; generated files are validated again when used.

Initialize computes the `collect_metrics` output once: badges enabled on any ref, **or** evidence enabled for the exact branch, **or** InfluxDB enabled for the exact branch. Build and Quality consume that decision without recomputing it. Collection does not enable scanners, change security enforcement, or authorize publication. Grafana export uses the same branch eligibility function; badge publication, evidence retention and publication/concurrency remain independent. Initialize and Finalize deliberately use fixed GitHub-hosted runners: Initialize must resolve the configuration before runner inheritance, and Finalize must work even when Initialize fails.

## 3. Complete common defaults

```yaml
# Common CI defaults. Builder-specific toolchains are loaded separately.
version: 1
badges:
  enabled: false
release:
  evidence:
    enabled: false
    branches: [main]
    retention_days: 90
metrics:
  influxdb:
    enabled: false
    branches: [main, develop]
    timeout: 5s
runners:
  default: ubuntu-26.04
  docker_build: null
  docker_quality: null
  helm_build: null
  helm_quality: null
  publish: null
  build: null
  quality: null
cleanup:
  docker_build: false
  docker_quality: false
  helm_build: false
  helm_quality: false
  publish: false
  docker_build_cache: true
  docker_before_export: true
  build: false
  quality: false
security:
  sonar:
    enabled: true
    quality_gate: true
    timeout: 10m
  hadolint:
    enabled: true
    failure_threshold: warning
  trivy:
    docker:
      enabled: true
      severity: HIGH,CRITICAL
      ignore_unfixed: true
      fail_on_vulnerability: true
      timeout: 7m
    helm:
      enabled: true
      severity: HIGH,CRITICAL
      fail_on_misconfiguration: false
      timeout: 7m
    build:
      enabled: true
      severity: HIGH,CRITICAL
      ignore_unfixed: false
      fail_on_vulnerability: false
      timeout: 7m
  sbom:
    docker:
      enabled: true
    build:
      enabled: true
docker:
  source: docker
  destination: target/docker
  defaults:
    namespace: bruxless
    publish: true
    build_args: {}
  images: []
helm:
  source: helm
  destination: target/helm
  defaults:
    publish: true
  charts: []
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `version` | `1` | Only schema version 1 is supported. |
| `badges.enabled` | `false` | Collect and report current indicators; publish persistent badges on exact main/develop branches. |
| `release.evidence.enabled` | `false` | Generate evidence for selected successful branches. |
| `release.evidence.branches` | `[main]` | Exact branch names, case-sensitive. |
| `release.evidence.retention_days` | `90` | Requested artifact retention (1–90 days). |
| `metrics.influxdb.enabled` | `false` | Export metrics independently of badges. |
| `metrics.influxdb.branches` | `[main, develop]` | Exact branch names, case-sensitive. |
| `metrics.influxdb.timeout` | `5s` | Export request timeout (1–30 seconds). |
| `runners.default` | `ubuntu-26.04` | Default Linux runner label or array of labels. |
| `runners.docker_build` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.docker_quality` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.helm_build` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.helm_quality` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.publish` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.build` | `null` | Null inherits runners.default; otherwise label or label array. |
| `runners.quality` | `null` | Null inherits runners.default; otherwise label or label array. |
| `cleanup.docker_build` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.docker_quality` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.helm_build` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.helm_quality` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.publish` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.docker_build_cache` | `true` | Prune Docker builder cache on GitHub-hosted runner after build. |
| `cleanup.docker_before_export` | `true` | Remove restored build directory and local Maven repository before export on GitHub-hosted runner. |
| `cleanup.build` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `cleanup.quality` | `false` | Opt-in SDK cleanup for this job; GitHub-hosted only. |
| `security.sonar.enabled` | `true` | Enable this scanner or SBOM operation. |
| `security.sonar.quality_gate` | `true` | Gate only publishing branch families when Sonar enabled. |
| `security.sonar.timeout` | `10m` | Maximum gate polling duration (1m–30m); includes queue wait. |
| `security.hadolint.enabled` | `true` | Enable this scanner or SBOM operation. |
| `security.hadolint.failure_threshold` | `warning` | Passed to Hadolint CLI. |
| `security.trivy.docker.enabled` | `true` | Enable this scanner or SBOM operation. |
| `security.trivy.docker.severity` | `HIGH,CRITICAL` | Comma-separated Trivy severity filter; passed to CLI. |
| `security.trivy.docker.ignore_unfixed` | `true` | Exclude findings without known fixes when true. |
| `security.trivy.docker.fail_on_vulnerability` | `true` | Block publication on matching findings. |
| `security.trivy.docker.timeout` | `7m` | Trivy timeout per invocation; passed to CLI. |
| `security.trivy.helm.enabled` | `true` | Enable this scanner or SBOM operation. |
| `security.trivy.helm.severity` | `HIGH,CRITICAL` | Comma-separated Trivy severity filter; passed to CLI. |
| `security.trivy.helm.fail_on_misconfiguration` | `false` | Whether matching misconfigurations block publication. |
| `security.trivy.helm.timeout` | `7m` | Trivy timeout per invocation; passed to CLI. |
| `security.trivy.build.enabled` | `true` | Enable this scanner or SBOM operation. |
| `security.trivy.build.severity` | `HIGH,CRITICAL` | Comma-separated Trivy severity filter; passed to CLI. |
| `security.trivy.build.ignore_unfixed` | `false` | Exclude findings without known fixes when true. |
| `security.trivy.build.fail_on_vulnerability` | `false` | Informational findings by default; technical failure still blocks. |
| `security.trivy.build.timeout` | `7m` | Trivy timeout per invocation; passed to CLI. |
| `security.sbom.docker.enabled` | `true` | Retain complementary Syft inventory and generate Trivy SBOM even when the vulnerability scan is disabled. Active scans always generate and retain the Trivy SBOM. |
| `security.sbom.build.enabled` | `true` | Retain builder SBOM even when the vulnerability scan is disabled; npm also generates it. Active scans always require and retain the SBOM. |
| `docker.source` | `docker` | Template source (npm); Maven uses profiles instead. |
| `docker.destination` | `target/docker` | Generated template directory (npm). |
| `docker.defaults.namespace` | `bruxless` | Local image namespace; not the ECR repository prefix. |
| `docker.defaults.publish` | `true` | Whether final image is exported, scanned and published. |
| `docker.defaults.build_args` | `{}` | Public build arguments; never store secrets. |
| `docker.images` | `[]` | Ordered image definitions; empty disables Docker jobs. |
| `helm.source` | `helm` | Template source (npm). |
| `helm.destination` | `target/helm` | Generated template directory (npm). |
| `helm.defaults.publish` | `true` | Whether chart is pushed; all charts are packaged and checked. |
| `helm.charts` | `[]` | Ordered chart definitions; empty disables Helm jobs. |

## 4. Builder settings

```yaml
maven:
  java_version: 21
  java_distribution: temurin
  pom_file: pom.xml
```

```yaml
npm:
  node_version: '24'
```

Maven Java version is an integer ≥ 8; distribution and POM path are nonempty strings. npm Node version is a nonempty string, e.g. `"24"`. Only the active builder section is allowed. Maven and npm release settings are separate workflow inputs.

## 5. Docker and Helm item definitions

| Docker item field | Type | Requirement / default |
| --- | --- | --- |
| `name` | string | Required per image; lowercase, starts with alphanumeric, then alphanumeric, `.`, `_`, `-`; unique. |
| `context` | path | Required after defaults; may be supplied in docker.defaults. |
| `dockerfile` | path | Required after defaults; relative to checkout, not context. |
| `namespace` | string | bruxless; same naming pattern as name. |
| `publish` | boolean | true; false means local intermediate image. |
| `build_args` | object | {}; values string, number or boolean; passed as --build-arg. |
| `target` | string | Optional multi-stage build target. |

| Helm item field | Type | Requirement / default |
| --- | --- | --- |
| `name` | string | Required per chart; unique; same naming pattern as Docker name. |
| `path` | path | Required after defaults; may be supplied in helm.defaults. |
| `publish` | boolean | true; false still packages, renders, lints and scans. |

The same fields except `name` may be defined in the corresponding defaults object. Do not use absolute paths or `..` path segments in distribution settings. The schema checks severity, timeout and Hadolint threshold as nonempty strings, not as full CLI enums; invalid values may fail later at tool execution. There are no compatibility aliases.

## 6. Project examples

### patientmanager

**Caller**

```yaml
name: "🔧 Continuous Integration"
run-name: Build ${{ github.repository }} for branch ${{ github.ref_name }}
on:
  push:
    branches: ['**']
permissions:
  contents: write
  actions: write
jobs:
  build:
    name: "CI"
    uses: bruxless/sre-github-workflow/.github/workflows/java-microservice-ci-default.yml@v2
    with:
      project_name: patientmanager
      config_file: .github/ci-config.yaml
      slack_channel_id_ci: 'C03KTE2LJQY'
      slack_channel_id_ci_release: 'C04LQJQNCP9'
      sonar_organization: bruxless
      sonar_project_key: bruxless_backend-java-patientmanager
      ecr_url: 482238507660.dkr.ecr.eu-west-1.amazonaws.com
    secrets:
      SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}
      SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
      AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
      AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
```

**Configuration**

```yaml
version: 1
# Optional Linux runner overrides. Omit to use the shared defaults.
# runners:
#   default: ubuntu-26.04
#   build: ubuntu-26.04
#   quality: ubuntu-26.04
#   docker_build: bruxless-linux-large
#   docker_quality: [self-hosted, linux, x64, docker]
maven:
  java_version: 21
docker:
  defaults:
    context: patientmanager-service/target
  images:
    - name: patientmanager-base-java21
      dockerfile: patientmanager-service/target/base-java21.Dockerfile
      publish: false
    - name: patientmanager-base-liquibase
      dockerfile: patientmanager-service/target/base-liquibase.Dockerfile
      publish: false
    - name: patientmanager-service
      dockerfile: patientmanager-service/target/service.Dockerfile
    - name: patientmanager-db
      context: patientmanager-domain/target
      dockerfile: patientmanager-service/target/db.Dockerfile
helm:
  charts:
    - name: patientmanager
      path: patientmanager-service/target/helm/patientmanager

# Optional shared cleanup and security overrides.
# cleanup:
#   build: false
#   quality: false
# security:
#   trivy:
#     build:
#       fail_on_vulnerability: false
#   sbom:
#     build:
#       enabled: true
```

### webconsole

**Caller**

```yaml
name: "🔧 Continuous Integration"
run-name: Build ${{ github.repository }} for branch ${{ github.ref_name }}
on:
  push:
    branches: ['**']
permissions:
  contents: write
  actions: write
jobs:
  build:
    name: "CI"
    uses: bruxless/sre-github-workflow/.github/workflows/js-web-ci-default.yml@v2
    with:
      project_name: webconsole
      config_file: .github/ci-config.yaml
      slack_channel_id_ci: 'C03KTE2LJQY'
      slack_channel_id_ci_release: 'C04LQJQNCP9'
      sonar_organization: bruxless
      sonar_project_key: bruxless_backend-js-webconsole
      ecr_url: 482238507660.dkr.ecr.eu-west-1.amazonaws.com
    secrets:
      SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}
      SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
      AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
      AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
```

**Configuration**

```yaml
version: 1
npm:
  node_version: "24"
# Optional runner overrides.
# runners:
#   build: ubuntu-26.04
#   quality: ubuntu-26.04
#   docker_quality: bruxless-linux-large
docker:
  source: docker
  destination: target/docker
  defaults:
    context: .
  images:
    - name: webconsole-service
      dockerfile: target/docker/service.Dockerfile
    - name: webconsole-metrics
      dockerfile: target/docker/metrics.Dockerfile
helm:
  source: helm
  destination: target/helm/webconsole
  charts:
    - name: webconsole
      path: target/helm/webconsole

# Optional shared cleanup and security overrides.
# cleanup:
#   build: false
#   quality: false
# security:
#   trivy:
#     build:
#       fail_on_vulnerability: false
#   sbom:
#     build:
#       enabled: true
```

### Keycloak: multiple final images, no Helm

Example derived from the supplied legacy Keycloak workflow. Preserve its Sonar key `bruxless_backend-keycloak` in the Maven caller. The overrides retain its disabled quality gate and blocking dependency vulnerability policy.

```yaml
version: 1
maven:
  java_version: 21
docker:
  images:
  - name: keycloak-theme
    context: bruxless-theme/target
    dockerfile: bruxless-theme/target/Dockerfile
  - name: keycloak-eventlistener-rabbitmq
    context: eventlistener-rabbitmq/target
    dockerfile: eventlistener-rabbitmq/target/Dockerfile
  - name: keycloak-emailtemplate-rabbitmq
    context: emailtemplate-rabbitmq/target
    dockerfile: emailtemplate-rabbitmq/target/Dockerfile
  - name: keycloak-resource-deleteuser
    context: resource-deleteuser/target
    dockerfile: resource-deleteuser/target/Dockerfile
  - name: keycloak-resource-zendesksdkauth
    context: resource-zendesksdkauth/target
    dockerfile: resource-zendesksdkauth/target/Dockerfile
  - name: keycloak-eventlistener-patientmanager
    context: eventlistener-patientmanager/target
    dockerfile: eventlistener-patientmanager/target/Dockerfile
  - name: keycloak-requiredaction-verifyemailbycode
    context: requiredaction-verifyemailbycode/target
    dockerfile: requiredaction-verifyemailbycode/target/Dockerfile
security:
  sonar:
    quality_gate: false
  trivy:
    build:
      fail_on_vulnerability: true
```

## 7. Release interfaces

### `java-microservice-release-default.yml`

| Input | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `runner` | string | false | ubuntu-26.04 | Linux runner label for release preparation |
| `config_file` | string | true | — | Project configuration file path |
| `source_branch` | string | false | develop |  |
| `destination_branch` | string | false | main |  |
| `destination_version` | string | false | (empty) | Release version (defaults to removing SNAPSHOT) |
| `source_version` | string | false | (empty) | Next development version (defaults to Maven's next SNAPSHOT) |
| `dry_run` | boolean | false | true | Prepare the release without pushing |
| `github_app_id` | string | false | `287702` |  |

| Secret | Required |
| --- | --- |
| `BRUXLESS_GH_APP_KEY` | true |

### `js-web-release-default.yml`

| Input | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `runner` | string | false | ubuntu-26.04 | Linux runner label for release preparation |
| `node_version` | string | false | 24 | Node.js version |
| `source_branch` | string | false | develop |  |
| `destination_branch` | string | false | main |  |
| `destination_version` | string | false | (empty) | Release version (defaults to removing the prerelease suffix) |
| `source_version` | string | false | (empty) | Next development version (defaults to the next patch with SNAPSHOT suffix) |
| `dry_run` | boolean | false | true | Prepare the release without pushing |
| `github_app_id` | string | false | `287702` |  |

| Secret | Required |
| --- | --- |
| `BRUXLESS_GH_APP_KEY` | true |

### patientmanager release caller

```yaml
name: "🏷️ Release"

on:
  workflow_dispatch:
    inputs:
      source_branch:
        description: "Source branch"
        type: string
        default: develop
      destination_branch:
        description: "Destination branch"
        type: string
        default: main
      destination_version:
        description: "Release version (optional)"
        type: string
      source_version:
        description: "Next development version (optional)"
        type: string
      dry_run:
        description: "Do not push"
        type: boolean
        default: true

permissions:
  contents: read

jobs:
  release:
    name: "🏷️ Release"
    uses: bruxless/sre-github-workflow/.github/workflows/java-microservice-release-default.yml@v2
    with:
      runner: ${{ vars.CI_RELEASE_RUNNER || 'ubuntu-26.04' }}
      config_file: .github/ci-config.yaml
      source_branch: ${{ inputs.source_branch }}
      destination_branch: ${{ inputs.destination_branch }}
      destination_version: ${{ inputs.destination_version }}
      source_version: ${{ inputs.source_version }}
      dry_run: ${{ inputs.dry_run }}
    secrets:
      BRUXLESS_GH_APP_KEY: ${{ secrets.BRUXLESS_GH_APP_KEY }}
```

### webconsole release caller

```yaml
name: "🏷️ Release"

on:
  workflow_dispatch:
    inputs:
      source_branch:
        description: "Source branch"
        type: string
        default: develop
      destination_branch:
        description: "Destination branch"
        type: string
        default: main
      destination_version:
        description: "Release version (optional)"
        type: string
      source_version:
        description: "Next development version (optional)"
        type: string
      dry_run:
        description: "Do not push"
        type: boolean
        default: true

permissions:
  contents: read

jobs:
  release:
    name: "🏷️ Release"
    uses: bruxless/sre-github-workflow/.github/workflows/js-web-release-default.yml@v2
    with:
      runner: ${{ vars.CI_RELEASE_RUNNER || 'ubuntu-26.04' }}
      node_version: "24"
      source_branch: ${{ inputs.source_branch }}
      destination_branch: ${{ inputs.destination_branch }}
      destination_version: ${{ inputs.destination_version }}
      source_version: ${{ inputs.source_version }}
      dry_run: ${{ inputs.dry_run }}
    secrets:
      BRUXLESS_GH_APP_KEY: ${{ secrets.BRUXLESS_GH_APP_KEY }}
```


## Project-specific Trivy exclusions

An optional `.trivyignore` at the repository root is used by Maven/NPM, Docker and Helm Trivy scans. The runtime explicitly passes `--ignorefile` when the file exists and logs its presence or absence. Docker and Helm build jobs copy the file unchanged as `trivyignore.txt` into their existing temporary distribution artifacts, so quality jobs do not need a repository checkout. Trivy itself evaluates exclusion syntax and expiration dates. No additional configuration is required. After upgrading from a version that did not transfer this file, start a new full CI run rather than retrying only a quality job with an older transfer artifact.


### Exception convention

Document the reason, tracking issue and expiration for each exception. Trivy itself interprets the file; the framework does not parse or extend expiration dates.

```text
# GraphQL Java embeds an older Guava version.
# Track removal in the project issue tracker.
CVE-2026-102554 exp:2027-01-01
```

## Optional Grafana Cloud metrics

`metrics.influxdb.enabled` defaults to `false`; `metrics.influxdb.branches` defaults to `[main, develop]` (exact branch names), and `metrics.influxdb.timeout` defaults to `5s` (1–30 seconds). The connection inputs can be omitted when the GitHub variables are configured. Pass the `INFLUXDB_TOKEN` secret through the caller. See [Grafana Cloud dashboard](grafana.md) for configuration, metrics and import instructions.

## Optional private badges

`badges.enabled` (boolean, default `false`) enables current-run Slack and Actions summary metrics on all refs; persistent private SVG badges and a metrics snapshot are published only for exact `main` and `develop` branches. Evidence and InfluxDB collection are independently enabled and branch-filtered. See [Private CI badges](badges.md) for permissions, supported indicators and README examples.

## Release evidence

Optional `release.evidence.enabled` (default: false), `release.evidence.branches` (exact branch names, default: `[main]`) and `release.evidence.retention_days` (integer 1–90, default: 90) control the evidence workflow artifact and its Release attachment when applicable. See [Release evidence](release-evidence.md).

### Independent Trivy severity filters

All three scans default to `HIGH,CRITICAL`. Maven and npm use `security.trivy.build`, Docker uses `security.trivy.docker`, and Helm uses `security.trivy.helm`. Each accepts its own comma-separated severity list; setting one does not change the others or the blocking policy. For example:

```yaml
security:
  trivy:
    build:
      severity: MEDIUM,HIGH,CRITICAL
    docker:
      severity: CRITICAL
    helm:
      severity: HIGH,CRITICAL
```

Omit a severity key to inherit the central default. Explicit project overrides retain precedence. Use `UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL` to report all severities. Findings, SARIF reports and badge/metrics counts describe the selected filter; an excluded severity is not evidence that no such vulnerabilities exist. Scanner execution failures remain blocking.
