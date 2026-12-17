# Changelog

## Unreleased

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

## 2.0.0

Initial documented V2 release baseline (not yet tagged by this archive).

- Independent Maven/NPM, Docker, Helm, publication and finalization jobs.
- Private CI badges, compact Slack reporting, and test/quality/security metrics.
- Current-attempt job and step timing summary.
- Registry publication digests in the CI summary and private metrics snapshot.
- Regression checks for reporting, Python test collection and release tooling.
