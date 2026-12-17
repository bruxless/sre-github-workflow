# Grafana Cloud CI/CD dashboard

The optional CI metrics exporter sends one Influx line-protocol HTTP request from Finalize to an existing Grafana Cloud Metrics instance. The dashboard reads the resulting Prometheus series; it does not require an InfluxDB database or a second data source.

## Configure the export

In the organization or consuming repository Actions settings:

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `INFLUXDB_URL` | Trusted HTTPS endpoint ending in `/api/v1/push/influx/write` |
| Variable | `INFLUXDB_INSTANCE_ID` | Numeric Grafana Cloud Metrics instance ID (Prometheus username) |
| Secret | `INFLUXDB_TOKEN` | Dedicated Cloud Access Policy token with metrics write permission on the intended stack |

Grant the consuming repositories access to these variables and the secret. The reusable workflow automatically reads these GitHub variables if its connection inputs are empty. Existing explicit `with.influxdb_url` and `with.influxdb_instance_id` inputs take precedence and remain supported. Pass the secret through `secrets.INFLUXDB_TOKEN`. The provided Maven and npm example callers already do this. Configure `metrics.influxdb` in the project `.github/ci-config.yaml`:

```yaml
metrics:
  influxdb:
    enabled: true
    branches: [main, develop]
    timeout: 5s
```

The exporter is disabled by default, matches branch names exactly, and accepts a timeout of 1–30 seconds. Missing configuration and failed exports are non-blocking. Only trusted administrators should configure the endpoint. Do not write tokens into Git or dashboard JSON.

## Import the dashboard

1. Open **Dashboards → New → Import dashboard** in Grafana.
2. Upload [bruxless-ci-overview.json](../grafana/bruxless-ci-overview.json).
3. Select the existing Grafana Cloud **Prometheus** data source containing `bruxless_ci_*` metrics. No write token is required for the dashboard.
4. Choose the destination folder and click **Import**. The stable dashboard UID is `bruxless-ci-overview`; choose a different UID if you want to keep a previous copy.
5. The initial selection is `develop`, all builders, all repositories, the last seven days, and a five-minute refresh. Select `main` or adjust the time range as needed.

Repository and builder filters are discovered from observed build metrics. Newly onboarded repositories appear after a successful metrics export in the chosen time range.

## GitHub Actions links

The **Pipeline** column is clickable in all seven matrix tables. It opens the latest linkable GitHub Actions run in the selected time range; when no numeric run ID is available, it opens the repository Actions history instead. Run IDs are exported as numeric values, not labels, adding only one stored series per pipeline. No historical IDs are fabricated. The hidden table fields are derived at query time and do not increase stored series cardinality. Reruns share the same run ID. Individual metrics may originate from different runs, and the latest linkable run may be older than a more recent status exported without an ID. Coverage and duration charts also link to repository Actions history. Private GitHub access remains required; no API token is stored in the dashboard. The Pipeline links use Grafana's RegExp Extract fields transformation (Grafana 11.5 or later).

## Metric interpretation

| Section | Contents |
| --- | --- |
| Overview | Latest reported success/failure/cancellation, average available coverage and passed-test count |
| Microservices status | One row per repository, branch and builder, received build attempts, success rate, elapsed time |
| Quality & tests | Coverage history, latest unit/integration numbers, optional new coverage, debt, duplications and ratings |
| Security | Quality gates, security rating, Trivy severity counts by target |
| Performance | Elapsed and observed job-time history, ten slowest jobs by mean duration, latest job outcomes and durations |

- CI data is event-driven. Latest-value panels use `last_over_time` across the selected range. Historical panels use per-display-bucket results instead of interpreting gauges as counters. Build-attempt counts reflect received samples and include reruns, not unique commits or all GitHub executions.
- Missing reports or metrics are unknown, not zero. Latest quality/test/scan observations can be older than the most recent build result if that build did not complete the relevant checks. Coverage means are unweighted across available pipelines; tests are last reported totals, not a sum across historical runs.
- `bruxless_ci_sonar_new_coverage` may be absent when SonarCloud has no new coverable lines. Trivy counts reflect the scan policy and may overlap across targets; a missing scan is not evidence of zero findings.
- Elapsed and cumulative job times are sampled during Finalize, not full billed runner time. Individual steps are not exported. Job status labels use workflow job IDs; duration labels use GitHub display names, so the two detailed job tables remain separate.

To verify ingestion in Explore:

```promql
last_over_time(bruxless_ci_build_success[24h])
```

```promql
count by (__name__) (last_over_time({__name__=~"bruxless_ci_.+"}[24h]))
```

The JSON defines no credentials and uses the data-source mapping chosen during import. It requires the built-in Grafana Stat, Table, Time series and Bar gauge panels only.

## CI/CD Weather dashboard

Import `grafana/bruxless-ci-weather.json` as a separate dashboard (UID `bruxless-ci-weather`), using the same Prometheus data source. It is designed as a compact health view, with four large KPI cards, per-pipeline status tiles, build activity, security indicators, coverage and elapsed-duration comparisons, and a single drill-down table. The status tiles link to repository Actions history; the Pipeline column links to the latest identifiable build or falls back to history. The header link opens the detailed dashboard with the current filters and time range. No additional metrics or plugins are necessary.

Healthy pipelines is the proportion of reporting pipelines whose latest observed build succeeded (100% green, 80–99.9% orange, below 80% red). Missing pipelines are not counted as healthy or unhealthy. Coverage is the mean of latest available repository/branch/builder values, not a weighted project-wide line coverage. Tests passed is the sum of last reported passed tests, not historical executions. Security metrics use the most recent available scan values; not every build necessarily produced each metric.

## CI/CD cost estimates

Import `grafana/bruxless-ci-costs.json` (UID `bruxless-ci-costs`) into the same Prometheus data source. It defaults to all branches, builders and repositories over 30 days. Set **USD / observed job minute** to a non-negative numeric blended rate applicable to your own environment (default `0.01` is illustrative, not a quoted GitHub price).

The dashboard shows estimated total cost, observed job hours, reported attempts, timing availability, costs by repository and completed job, rolling 24-hour cost, failed-attempt cost and average cost per timed attempt. Each interval total sums the original event samples with `sum_over_time`; the trend is a rolling 24-hour window, not a disjoint daily sum. Do not add its plotted points together.

These amounts are estimates, not billed runner minutes or GitHub invoices. Parallel jobs are counted separately; the finalizer tail, absent timing, missing exports, GitHub billing rounding, different runner prices, self-hosted expenses, allowances, credits, and storage/network charges are not incorporated. The same blended rate applies to every selected runner. Completed-job costs exclude the partial finalizer and may differ from total cost. Adjust filters and time range before comparing projects.

Most panels use the existing metrics and support historical samples. Failure cost attribution uses the new numeric field `bruxless_ci_build_failed_observed_job_seconds`, zero for an observed successful or cancelled attempt and absent when timing is unknown. Historical runs before this exporter update have no failure attribution; consult the coverage indicator before interpreting failed-attempt cost. Only one extra time series per reporting pipeline is introduced, with no new labels, requests or GitHub API calls.

Sonar gate diagnostics are numeric flags under `bruxless_ci_sonar_quality_gate_`: `timeout`, `analysis_error`, `config_error`, `unavailable`, `disabled`, `not_run`, and `warn`. Unknown gate verdicts do not emit `quality_gate_passed`; use the diagnostic flags to distinguish them from actual rejections.
