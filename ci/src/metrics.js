import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { influxdbEnabled } from './config.js';
import { gateStatus } from './sonar-gate.js';
import { annotation } from './reporting.js';
import { overallStatus } from './finalize.js';

const parse = value => { try { return JSON.parse(value || 'null'); } catch { return null; } };
// eslint-disable-next-line no-control-regex -- Strip control characters from external input.
const escapeTag = value => String(value).replace(/[\x00-\x1f\x7f]/g, '_').replace(/[\\ ,=]/g, '\\$&');

/** Export numeric fields only; omit unknown values rather than inventing zeroes. */
export function line(measurement, tags, fields) {
    const values = Object.entries(fields).filter(([, value]) => Number.isFinite(value));
    if (!values.length) return null;
    return `${measurement}${Object.entries(tags).map(([key, value]) => `,${key}=${escapeTag(value)}`).join('')} ${values.map(([key, value]) => `${key}=${value}`).join(',')}`;
}

/** A bounded set of series: no commit, build ID, version or run ID labels. */
export function collectMetrics(env, jobs, config, performance) {
    const tags = { repository: env.GITHUB_REPOSITORY, branch: env.GITHUB_REF_NAME, builder: config.builder };
    const lines = [];
    const add = (name, labels, fields) => { const result = line(`bruxless_ci_${name}`, { ...tags, ...labels }, fields); if (result) lines.push(result); };
    const jobResults = Object.entries(jobs).map(([name, job]) => [name, job.result]);
    if (env.CI_FINALIZE_STATUS === 'failure') jobResults.push(['finalize', 'failure']);
    const status = overallStatus(jobResults, env.CI_CANCELLED === 'true' || env.CI_FINALIZE_STATUS === 'cancelled');
    // Run IDs are values, not labels. Reject unsafe integers to avoid rounded links.
    const runId = /^\d+$/.test(env.GITHUB_RUN_ID || '') ? Number(env.GITHUB_RUN_ID) : NaN;
    add('build', {}, {
        success: Number(status === 'success'), failure: Number(status === 'failure'), cancelled: Number(status === 'cancelled'),
        run_id: Number.isSafeInteger(runId) && runId > 0 ? runId : undefined,
        run_number: Number(env.GITHUB_RUN_NUMBER || NaN), run_attempt: Number(env.GITHUB_RUN_ATTEMPT || NaN),
        elapsed_seconds: performance?.elapsedSeconds, observed_job_seconds: performance?.observedJobSeconds,
        failed_observed_job_seconds: Number.isFinite(performance?.observedJobSeconds)
            ? Number(status === 'failure') * performance.observedJobSeconds : undefined
    });
    for (const [job, result] of jobResults) add('job', { job }, { success: Number(result === 'success'), failure: Number(result === 'failure'), cancelled: Number(result === 'cancelled'), skipped: Number(result === 'skipped') });
    for (const job of performance?.jobs || []) {
        if (!job.partial) add('job_duration', { job: job.name }, { seconds: job.seconds });
    }
    const build = jobs[`${config.builder}-build`];
    const quality = jobs[`${config.builder}-quality`];
    const testMetrics = parse(build?.outputs?.test_metrics);
    for (const type of ['unit', 'integration']) {
        const tests = testMetrics?.[type];
        if (tests?.reports > 0 && !tests.unreadable) add('tests', { type }, Object.fromEntries(['total', 'passed', 'failed', 'errors', 'skipped'].map(key => [key, tests[key]])));
    }
    const sonar = parse(quality?.outputs?.sonar_metrics) || {};
    const fields = Object.fromEntries(['coverage', 'new_coverage', 'new_lines_to_cover', 'new_uncovered_lines', 'security_rating', 'reliability_rating', 'sqale_rating', 'sqale_index', 'duplicated_lines_density'].map(key => [key, sonar[key]]));
    const gate = gateStatus(quality?.outputs, sonar, config.security?.sonar?.enabled !== false);
    if (['PASSED', 'OK', 'ERROR', 'FAILED'].includes(gate)) fields.quality_gate_passed = Number(['PASSED', 'OK'].includes(gate));
    if (gate) {
        for (const status of ['TIMEOUT', 'ANALYSIS_ERROR', 'CONFIG_ERROR', 'UNAVAILABLE', 'DISABLED', 'NOT_RUN', 'WARN']) {
            fields[`quality_gate_${status.toLowerCase()}`] = Number(gate === status);
        }
    }
    add('sonar', {}, fields);
    for (const [target, job] of Object.entries({ dependencies: quality, docker: jobs['docker-quality'], helm: jobs['helm-quality'] })) {
        const scan = parse(job?.outputs?.scan_metrics);
        if (scan?.targets > 0 && scan.errors === 0) add('trivy', { target }, Object.fromEntries(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map(key => [key.toLowerCase(), scan.counts?.[key]])));
    }
    return lines.join('\n') + '\n';
}

/** No redirects: never forward the token to another host. */
export function writeEndpoint(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid HTTPS write endpoint');
    const path = url.pathname.replace(/\/$/, '');
    if (!path || path === '/api/prom/push' || path === '/api/v1/push/influx') url.pathname = '/api/v1/push/influx/write';
    else if (path === '/api/v1/push/influx/write') url.pathname = path;
    else throw new Error('Unsupported Influx write endpoint path');
    return url.toString();
}

/** Optional, one bounded request, independent of badge publishing and Slack. */
export async function exportMetrics(env, { request = fetch, read = readFileSync, warn = message => annotation('warning', message), log = console.log } = {}) {
    const jobs = parse(env.RESULTS);
    const config = parse(jobs?.initialize?.outputs?.config);
    const settings = config?.metrics?.influxdb;
    if (!influxdbEnabled(config, env.GITHUB_REF_NAME, env.GITHUB_REF_TYPE)) return 'skipped';
    if (!env.INFLUXDB_URL || !env.INFLUXDB_INSTANCE_ID || !env.INFLUXDB_TOKEN) {
        warn('CI metrics export skipped: missing InfluxDB URL, instance ID or token');
        return 'skipped';
    }
    try {
        const timeout = /^(?:[1-9]|[12][0-9]|30)s$/.test(settings.timeout) ? Number.parseInt(settings.timeout, 10) * 1000 : 5000;
        let performance;
        try { if (env.CI_PERFORMANCE_FILE) performance = parse(read(env.CI_PERFORMANCE_FILE, 'utf8')); } catch { /* Optional timing snapshot. */ }
        const response = await request(writeEndpoint(env.INFLUXDB_URL), {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
            headers: { Authorization: `Basic ${Buffer.from(`${env.INFLUXDB_INSTANCE_ID}:${env.INFLUXDB_TOKEN}`).toString('base64')}`, 'Content-Type': 'text/plain; charset=utf-8' },
            body: collectMetrics(env, jobs, config, performance)
        });
        if (!response.ok) { warn(`CI metrics export failed (HTTP ${response.status})`); return 'failed'; }
        log('CI metrics export: success');
        return 'success';
    } catch {
        // Never print the URL, credentials, response body or transport error details.
        warn('CI metrics export failed (invalid endpoint, network error or timeout)');
        return 'failed';
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await exportMetrics(process.env);
