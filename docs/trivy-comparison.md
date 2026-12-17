# Temporary Trivy comparison (v2-trivy)

This is a one-off experiment, not a configurable feature. Publish this revision to
`v2-trivy` and point selected Maven or npm CI callers to that ref. No new configuration
setting is needed. Other repositories should remain on `v2`.

## Methods

- Maven: filesystem, CycloneDX SBOM, filesystem with `--offline-scan`.
- npm: filesystem (existing directory exclusions), existing CycloneDX SBOM from
  `npm run cyclonedx`. Stale JSON is removed before generation. The experiment
  requires `target/bom.json`, with the current project version and dependency graph.
- Docker: direct image scan, followed by Trivy-generated CycloneDX and SBOM scan for
  every publishable image. Both scan OS and application libraries, use the same
  vulnerability policy, and target the local imported image. Syft and its
  published evidence are unchanged until the candidate is validated.
- Helm and other configuration/security checks are unchanged.

Maven must generate aggregate CycloneDX JSON at `target/bom.json` during the
normal lifecycle. The build removes stale output and transfers the current file
using the existing checksum manifest. The comparison validates the file.
Missing or invalid candidate SBOMs and generation errors are visible in the results.

## Results

The primary decision criteria are inventory fidelity, reliable vulnerability detection,
and reduced operational dependencies and complexity. Performance is secondary.
Review the summary status, distinct package identities, severity counts, and
differences in findings relative to the reference scan. Matching counts alone do
not establish equivalent coverage; review scope differences (including npm dev
dependencies), OS qualifiers, and affected package versions.

- `build-trivy-comparison`: Maven/npm raw JSON and `trivy-comparison.json`.
- `docker-trivy-comparison`: per-image JSON, candidate CycloneDX and SARIF,
  existing Syft SBOM where available, and per-image comparison JSON.

Only reference scans control publication and badge/Slack/Grafana metrics.
Candidate failures are reported without changing the existing security policy.
Docker reference metrics are aggregated once for all images, not per candidate.
Syft remains the official publication SBOM while the experiment runs.

Docker candidate timings include SBOM generation and scan, with generation
reported separately. Maven/npm SBOM generation occurs in the existing workflow
step and is not included in comparison scan times. Timings include report
conversion, and cache/DB warming can favor later scans. They are indicative only.
After real-run validation, remove the comparison code and retain only the selected
method per technology.
