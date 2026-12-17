# Temporary Maven Trivy comparison (v2-trivy)

This is a one-off experiment, not a configurable feature. Publish this revision to
`v2-trivy` and point the test repository's reusable Maven CI caller to that ref.
No new configuration setting is needed. The existing `security.trivy.build.enabled`
flag still controls dependency scanning. Other repositories should remain on `v2`.

The Maven Quality job runs three scans in order: filesystem, CycloneDX SBOM,
and filesystem with `--offline-scan`. They share the existing vulnerability
policy, timeout, ignore file and cache. JSON reports contain the package inventories
and are converted to SARIF without another scan.

Maven must generate its aggregate CycloneDX JSON at `target/bom.json` during
the normal lifecycle. The build removes stale output and transfers the current
file using the existing checksum manifest. The comparison validates the file
and marks a missing or invalid SBOM as an experimental error.

The summary shows duration, status, unique packages, vulnerabilities by severity,
and differences against the filesystem scan. The `build-trivy-comparison`
artifact contains the raw JSON reports and `trivy-comparison.json`, with package
and vulnerability identities and severity differences. Matching counts alone do
not establish equivalent coverage. The sequential order can favor later scans
through warmed caches; timings include report conversion.

Only the reference filesystem scan controls the existing quality policy and
badge/Slack/Grafana metrics. Experimental failures are reported without altering
publication policy. Both alternatives are attempted even when the reference fails.

After reviewing real results, remove the comparison command and report and retain
only the selected Maven scan method (preferably SBOM). npm is unchanged.
