# Changelog

## 2.0.0

Prepared for the first stable tag; promotion requires successful validation on GitHub.

- Harmonize integration input/variable precedence, make Slack optional and the legacy project name optional, centralize metrics eligibility in Initialize, and document configuration ownership. Preserve existing consumer workflows.
- Add framework-local ESLint, Ruff, JavaScript and Python coverage, optional SonarCloud with quality gate, CycloneDX/Trivy scans and per-run SVG quality badges.
- Upgrade the framework test runner and coverage provider to Vitest 5.1.2 after the self-scan identified vulnerable old test tooling.
- Verify release evidence before upload: complete registry records, archive checksums, publication identities and Docker SBOM hashes.
- Add configurable Sonar quality gate polling (10m by default), task-state logs and distinct timeout, analysis and API failure indicators. Preserve publication blocking.
- Add bounded retries for safe SonarCloud and GitHub reads and existing Slack message updates.
- Require committed npm lockfiles; remove obsolete comparison fixture code and refresh documentation. Add release changelog validation.

- Default all Trivy severity filters to HIGH,CRITICAL (builder, Docker and Helm), retaining independent project overrides and existing blocking policies.

- Update the existing Slack message to in progress when a partial retry starts; show attempt numbers and restore the run message identity on full retries when available. Preserve final notification and CI status semantics.

- Report current-run CI indicators in Slack and Actions summaries on every ref when badges are enabled, including Dependabot; retain SVG publication on exact main/develop branches. Collect evidence and configured InfluxDB metrics independently.

- Replace experimental Maven, npm and Docker comparisons with mandatory SBOM-based vulnerability scans when enabled. Preserve SARIF names, scan policies and metrics; bind the scanned Docker SBOM to publication and retain Syft as complementary inventory.

- Make release evidence branch selection configurable (exact names; defaults to main); allow artifact-only evidence on successful non-release builds without changing publication rules.

- Add an optional release evidence ZIP, with sanitized JUnit reports, available test/quality/security metrics, registry provenance and content checksums.
- Add a Grafana CI cost-estimate dashboard and one failure-attribution metric, using observed job durations and a configurable blended rate.

- Export the GitHub run ID as a low-cardinality numeric metric and add direct run links plus repository Actions links to the Grafana dashboard.

- Include the importable Bruxless CI/CD Grafana dashboard and documentation, with regression checks against the metrics exporter.

- Accept optional InfluxDB inputs and token in Maven/NPM CI callers; export numeric metrics in Finalize without affecting CI success.

Initial V2 baseline:

- Independent Maven/NPM, Docker, Helm, publication and finalization jobs.
- Private CI badges, compact Slack reporting, and test/quality/security metrics.
- Current-attempt job and step timing summary.
- Registry publication digests in the CI summary and private metrics snapshot.
- Regression checks for reporting, Python test collection and release tooling.
