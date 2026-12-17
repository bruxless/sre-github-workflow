# Release evidence bundle

Optionally retain a consolidated evidence ZIP for successful Maven and npm builds on selected branches. It is generated in Publish, after the upstream checks and any requested registry publication, before the GitHub Release is created or updated (if applicable). It does not rerun tests and scans. Selecting a non-publishing branch activates the normally skipped Publish job in evidence-only mode, without pushing images or charts or creating a GitHub Release.

## Enable per repository

Add to the consuming repository's `.github/ci-config.yaml`:

```yaml
release:
  evidence:
    enabled: true
    branches:
      - main
    retention_days: 90
```

The feature is off by default and the default branch list is `[main]`. Branch names are exact and case-sensitive, without wildcard expansion. Add `develop` or another exact branch name to retain evidence on that branch. Tags and pull-request refs are excluded; an empty list selects no branches. Selection affects evidence only, not the existing registry and GitHub release rules. The ZIP is retained as a workflow artifact on successful selected builds and attached to the GitHub Release only when release publication is already scheduled. The retention setting applies to the workflow artifact (1–90 days, subject to repository/organization limits); an attached Release asset remains with the release until removed. Start a new run after upgrading the shared workflow reference. No new secrets or permissions are required.

## Contents

- `release.json`: version, commit, run/attempt identity, security policy, inventory, missing data and generation stage.
- `build-metadata.json`, `metrics.json`, `quality/sonar.json`: existing metadata, test counts, quality gate, scanner summaries and upstream job results.
- `tests/unit/`, `tests/integration/`, `tests/unclassified/`: selected JUnit XML reports, stripped of properties, logs and failure text.
- `security/` and `sbom/`: existing SARIF and dependency/image SBOM reports.
- `publication/`: existing published registry digests and associated checksum record, when registry publication was requested.
- `checksums.sha256`: content checksums for every other archive member.

The filename is `<repository>-<version>-evidence-<run-id>-<attempt>.zip`; retries preserve their individual evidence names. Download it from the GitHub Release when applicable or the workflow artifact named `ci-evidence-<run-id>-<attempt>`. Publish now verifies all ZIP members and checksums, publication identity, provenance subjects, and the canonical Docker SBOM hashes before uploading. To independently recheck a downloaded archive from the central repository, run:

```bash
python3 ci/src/release-evidence.py --verify /path/to/evidence.zip
```

The verifier does not extract files. It checks internal consistency, not registry availability, actual remote image digests or chart archive bytes (the chart archive itself is not in the evidence ZIP). Checksums are not signatures or a substitute for independent attestation.

## Scope and limitations

Missing optional reports are recorded in the manifest, not represented as a clean scan. Build identity and current-attempt registry publication identity must match, and all expected publishable image and chart names must be recorded; missing expected registry provenance or a mismatched release tag prevents release attachment. Upstream data may have been produced by an earlier attempt of the same workflow run. Finalize has not run when the archive is generated: this archive is not proof of final pipeline success. Publication may already have occurred if evidence creation fails; existing registry pushes are not rolled back.

JUnit diagnostic output and arbitrary job outputs/configuration are deliberately excluded. Test names, project metadata, SARIF and SBOM may still contain internal project information; restrict access to the private repository and review the retained reports for sensitive content. Existing raw report attachments are unchanged. This provides traceability, not automatic regulatory compliance.
