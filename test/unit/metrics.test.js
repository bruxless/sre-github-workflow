import { it } from 'vitest';
import assert from 'node:assert/strict';
import { exportMetrics, collectMetrics, line, writeEndpoint } from '../../ci/src/metrics.js';

const config = { builder: 'maven', badges: { enabled: false }, metrics: { influxdb: { enabled: true, branches: ['main', 'develop'], timeout: '5s' } } };
const jobs = {
    initialize: { result: 'success', outputs: { config: JSON.stringify(config) } },
    'maven-build': { result: 'success', outputs: { test_metrics: JSON.stringify({ unit: { reports: 1, total: 42, passed: 41, skipped: 1, errors: 0, failed: 0 }, integration: { reports: 0, total: 0 } }) } },
    'maven-quality': { result: 'success', outputs: { sonar_metrics: JSON.stringify({ coverage: 83.5, new_lines_to_cover: 0, qualityGate: 'OK' }) } }
};
const env = { RESULTS: JSON.stringify(jobs), GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', GITHUB_REPOSITORY: 'bruxless/test', GITHUB_RUN_ID: '49884455168', GITHUB_RUN_NUMBER: '42', GITHUB_RUN_ATTEMPT: '1', INFLUXDB_URL: 'https://metrics.example.com/api/v1/push/influx/write', INFLUXDB_INSTANCE_ID: '123', INFLUXDB_TOKEN: 'test-secret' };

it('writes low-cardinality numeric metrics, ignoring missing reports and coverage', () => {
    const body = collectMetrics(env, jobs, config);
    assert.match(body, /bruxless_ci_build,repository=bruxless\/test,branch=develop,builder=maven success=1,failure=0,cancelled=0/);
    assert.match(body, /type=unit total=42,passed=41,failed=0,errors=0,skipped=1/);
    assert.doesNotMatch(body, /type=integration|new_coverage=|test-secret/);
    assert.match(body, /coverage=83.5,new_lines_to_cover=0,quality_gate_passed=1/);
    assert.equal(line('m', { name: 'a b,c=d\\e' }, { value: 1, unknown: null }), 'm,name=a\\ b\\,c\\=d\\\\e value=1');
});
it('sends one authenticated request without publishing badges', async () => {
    let calls = 0;
    const status = await exportMetrics(env, { request: async (url, options) => {
        calls++;
        assert.equal(url, env.INFLUXDB_URL);
        assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('123:test-secret').toString('base64'));
        assert.equal(options.redirect, 'error');
        assert.ok(options.signal instanceof AbortSignal);
        assert.match(options.body, /bruxless_ci_sonar/);
        return { ok: true, status: 204 };
    }, log: () => {} });
    assert.equal(status, 'success');
    assert.equal(calls, 1);
});
it('skips other branches, tags, disabled config and missing credentials', async () => {
    const disabled = { ...jobs, initialize: { outputs: { config: JSON.stringify({ ...config, metrics: { influxdb: { enabled: false } } }) } } };
    for (const overrides of [{ GITHUB_REF_NAME: 'feature/a' }, { GITHUB_REF_TYPE: 'tag' }, { INFLUXDB_TOKEN: '' }, { RESULTS: JSON.stringify(disabled) }]) {
        let calls = 0;
        assert.equal(await exportMetrics({ ...env, ...overrides }, { request: async () => { calls++; }, warn: () => {} }), 'skipped');
        assert.equal(calls, 0);
    }
});
it('does not expose credentials or fail the CI on export errors', async () => {
    const warnings = [];
    for (const request of [async () => ({ ok: false, status: 401 }), async () => { throw new Error('test-secret'); }]) {
        assert.equal(await exportMetrics(env, { request, warn: message => warnings.push(message) }), 'failed');
    }
    assert.equal(warnings.length, 2);
    assert.doesNotMatch(warnings.join(' '), /test-secret/);
    assert.throws(() => writeEndpoint('http://metrics.example.com'));
    assert.throws(() => writeEndpoint('https://metrics.example.com/api?token=secret'));
    assert.equal(writeEndpoint('https://metrics.example.com/api/prom/push'), env.INFLUXDB_URL);
});


it('emits the exact GitHub run ID as a numeric field, never as a label', () => {
    const body = collectMetrics(env, jobs, config);
    assert.match(body, / run_id=49884455168|,run_id=49884455168/);
    const tags = body.split('\n')[0].split(' ')[0];
    assert.doesNotMatch(tags, /run_id|49884455168/);
    for (const id of ['', '0', '-1', '123.5', 'not-an-id', '9007199254740993']) {
        assert.doesNotMatch(collectMetrics({ ...env, GITHUB_RUN_ID: id }, jobs, config), /run_id=/);
    }
});

it('attributes observed job seconds to failures without inventing timing or adding labels', () => {
    const performance = { observedJobSeconds: 120 };
    assert.match(collectMetrics(env, jobs, config, performance), /observed_job_seconds=120,failed_observed_job_seconds=0/);
    const failed = { ...jobs, 'maven-build': { result: 'failure' } };
    assert.match(collectMetrics(env, failed, config, performance), /observed_job_seconds=120,failed_observed_job_seconds=120/);
    assert.doesNotMatch(collectMetrics(env, failed, config, { observedJobSeconds: null }), /observed_job_seconds=/);
});
