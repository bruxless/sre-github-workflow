import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { collectBadges, renderBadge, testBadge, scanBadge, renderFiles, renderBadgeSummary, isNewer, publishBadges, reportBadges } from '../../ci/src/badges.js';
import { collectSonar } from '../../ci/src/badge-sonar.js';

const badgeCommit = 'a'.repeat(40);
const policy = { enabled: true, severity: 'HIGH,CRITICAL', ignore_unfixed: true };
const config = {
    builder: 'npm', badges: { enabled: true },
    docker: { images: [{ name: 'image', publish: true }] }, helm: { charts: [] },
    security: { sonar: { enabled: true }, hadolint: { enabled: true }, trivy: { build: policy, docker: policy, helm: policy } }
};
const counts = { total: 5, passed: 5, failed: 0, errors: 0, skipped: 0, reports: 1, unreadable: 0, outcome: 'success' };
const scan = { counts: { UNKNOWN: 0, LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 }, targets: 1, blocked: 0, errors: 0 };
function makeEnv(override = {}) {
    const jobs = {
        initialize: { result: 'success', outputs: { config: JSON.stringify(config) } },
        'npm-build': { result: 'success', outputs: { test_metrics: JSON.stringify({ unit: counts, integration: counts }) } },
        'npm-quality': { result: 'success', outputs: { sonar_metrics: JSON.stringify({ coverage: 85, new_coverage: 95, qualityGate: 'OK' }), eslint_outcome: 'success', scan_metrics: JSON.stringify(scan), scan_outcome: 'success' } },
        'docker-build': { result: 'success', outputs: { lint_outcome: 'success' } },
        'docker-quality': { result: 'success', outputs: { scan_metrics: JSON.stringify(scan), scan_outcome: 'success' } },
        'helm-build': { result: 'skipped' }, 'helm-quality': { result: 'skipped' }, publish: { result: 'success' },
        ...override
    };
    return { RESULTS: JSON.stringify(jobs), PROJECT_VERSION: '1.2.3', GITHUB_REPOSITORY: 'bruxless/test',
        GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', GITHUB_SHA: 'source', GITHUB_WORKFLOW_REF: 'bruxless/test/.github/workflows/build.yml@refs/heads/develop',
        GITHUB_RUN_ID: '123', GITHUB_RUN_NUMBER: '10', GITHUB_RUN_ATTEMPT: '1', GITHUB_SERVER_URL: 'https://github.com' };
}

describe('Private CI badge metrics', () => {
    it('renders escaped, self-contained SVGs', () => {
        const svg = renderBadge({ label: '<test>', value: 'A & B', color: 'green' });
        assert.ok(svg.includes('&lt;test&gt;: A &amp; B'));
        assert.ok(svg.includes('#4c1'));
        assert.ok(!svg.includes('<script'));
    });
    it('does not turn absent, failed or skipped reports green', () => {
        assert.equal(testBadge('Tests', null).color, 'gray');
        assert.equal(testBadge('Tests', { ...counts, reports: 0 }).color, 'gray');
        assert.equal(testBadge('Tests', { ...counts, unreadable: 1 }).color, 'gray');
        assert.equal(testBadge('Tests', { ...counts, outcome: 'failure' }).color, 'red');
        assert.equal(testBadge('Tests', { ...counts, passed: 4, skipped: 1 }).color, 'orange');
        assert.equal(testBadge('Tests', { ...counts, outcome: 'skipped' }).value, 'Not run');
        assert.equal(testBadge('Tests', counts).value, '5/5');
    });
    it('distinguishes scanner errors from policy findings and clean scans', () => {
        const job = data => ({ outputs: { scan_metrics: JSON.stringify(data), scan_outcome: 'success' } });
        assert.equal(scanBadge('Trivy', job(scan), policy).color, 'green');
        assert.equal(scanBadge('Trivy', job({ ...scan, errors: 1 }), policy).value, 'Scan error');
        assert.equal(scanBadge('Trivy', job({ ...scan, counts: { ...scan.counts, HIGH: 2 } }), policy).color, 'orange');
        assert.equal(scanBadge('Trivy', job({ ...scan, counts: { ...scan.counts, HIGH: 2 }, blocked: 1 }), policy).color, 'red');
        assert.equal(scanBadge('Trivy', { outputs: { scan_outcome: 'success' } }, policy).color, 'gray');
    });
    it('aggregates only enabled metrics and retains separate unit/integration counts', () => {
        const metrics = collectBadges(makeEnv(), '1.2.0');
        assert.equal(metrics.status, 'success');
        assert.equal(metrics.badges.release.value, '1.2.0');
        assert.equal(metrics.badges.coverage.value, '85.0%');
        assert.equal(metrics.badges['unit-tests'].value, '5/5');
        assert.equal(metrics.badges['integration-tests'].value, '5/5');
        assert.equal(metrics.badges['trivy-helm'], undefined);
        assert.equal(metrics.scans.docker.metrics.targets, 1);
        assert.ok(renderFiles(metrics)['metrics.json']);
        assert.ok(renderFiles(metrics)['README.md'].includes('unit-tests.svg'));
    });
    it('distinguishes no coverable new lines from missing coverage and preserves measured percentages', () => {
        for (const [sonar, value, color] of [
            [{ new_lines_to_cover: 0, new_uncovered_lines: 0 }, 'N/A', 'gray'],
            [{}, 'Unknown', 'gray'],
            [{ new_lines_to_cover: 10 }, 'Unknown', 'gray'],
            [{ new_coverage: 0, new_lines_to_cover: 10 }, '0.0%', 'red'],
            [{ new_coverage: 95, new_lines_to_cover: 10 }, '95.0%', 'green']
        ]) {
            const metrics = collectBadges(makeEnv({ 'npm-quality': { result: 'success', outputs: { sonar_metrics: JSON.stringify(sonar) } } }));
            assert.deepEqual(metrics.badges['new-coverage'], { label: 'New Coverage', value, color });
        }
    });
    it('reports the enforced gate timeout even if optional metrics indicate success', () => {
        const metrics = collectBadges(makeEnv({ 'npm-quality': { result: 'failure', outputs: {
            gate_status: 'TIMEOUT', sonar_metrics: JSON.stringify({ qualityGate: 'OK' })
        } } }));
        assert.equal(metrics.badges.build.color, 'red');
        assert.equal(metrics.badges['quality-gate'].value, 'Timeout');
        assert.equal(metrics.badges['quality-gate'].color, 'orange');
        assert.equal(metrics.sonar.gateStatus, 'TIMEOUT');
    });
    it('ignores disabled or uninitialized configurations', () => {
        assert.equal(collectBadges(makeEnv({ initialize: { result: 'failure', outputs: {} } })), null);
        assert.equal(collectBadges(makeEnv({ initialize: { outputs: { config: JSON.stringify({ ...config, badges: { enabled: false } }) } } })), null);
    });
    it('shows upstream failures and skipped downstream checks', () => {
        const metrics = collectBadges(makeEnv({ 'npm-build': { result: 'failure', outputs: { test_metrics: JSON.stringify({ unit: { ...counts, outcome: 'failure' }, integration: { outcome: 'skipped' } }) } }, 'npm-quality': { result: 'skipped' }, 'docker-build': { result: 'skipped' }, 'docker-quality': { result: 'skipped' }, publish: { result: 'skipped' } }));
        assert.equal(metrics.badges.build.color, 'red');
        assert.equal(metrics.badges['unit-tests'].color, 'red');
        assert.equal(metrics.badges['integration-tests'].value, 'Not run');
        assert.equal(metrics.badges.coverage.color, 'gray');
        assert.equal(metrics.badges['trivy-docker'].value, 'Not run');
    });
    it('does not overwrite a newer run or attempt', () => {
        const current = collectBadges(makeEnv());
        assert.equal(isNewer({ ...current, runAttempt: 2 }, current), true);
        assert.equal(isNewer({ ...current, runAttempt: 0 }, current), false);
        assert.equal(isNewer({ ...current, runId: '124', runNumber: 11 }, current), true);
        assert.equal(isNewer({ ...current, runId: '122', runNumber: 9 }, current), false);
    });
});

describe('CI badge job summary', () => {
    it('uses immutable private SVG URLs and keeps the text values visible', () => {
        const metrics = collectBadges(makeEnv(), '1.2.0');
        const markdown = renderBadgeSummary(metrics, { status: 'published', commitSha: badgeCommit });
        assert.match(markdown, /## 🏷️ CI Metrics & Badges/);
        assert.match(markdown, /Run #10 · Attempt 1 · develop/);
        assert.match(markdown, /\| Unit Tests \| 🟢 \*\*5\/5\*\*/);
        assert.ok(markdown.includes(`https://github.com/bruxless/test/raw/${badgeCommit}/develop/unit-tests.svg`));
        assert.ok(markdown.includes(`/blob/${badgeCommit}/develop/metrics.json`));
        assert.doesNotMatch(markdown, /ci-badges\/develop|raw\/ci-badges|Trivy Helm/);
    });
    it('retains the current run results without images when publication fails or is superseded', () => {
        const metrics = collectBadges(makeEnv({ 'npm-quality': { result: 'failure' } }));
        for (const status of ['failed', 'superseded']) {
            const markdown = renderBadgeSummary(metrics, { status });
            assert.ok(markdown.includes(`Badge publication: ${status}`));
            assert.ok(markdown.includes('| Build | 🔴 **FAILURE** |'));
            assert.ok(markdown.includes('| Coverage | ⚪ **Unknown** |'));
            assert.doesNotMatch(markdown, /!\[|\/raw\/|\| Badge \|/);
        }
    });
    it('escapes Markdown and HTML values and never links a mutable ref', () => {
        const metrics = collectBadges(makeEnv());
        metrics.badges.version.value = 'a|b <script> *x* [y]\n# heading';
        const markdown = renderBadgeSummary(metrics, { status: 'published', commitSha: 'ci-badges' });
        assert.ok(markdown.includes('a&#124;b &lt;script&gt; &#42;x&#42; &#91;y&#93; # heading'));
        assert.doesNotMatch(markdown, /<script>|\/raw\/|\n# heading/);
    });
});

describe('All-ref reporting with restricted badge publication', () => {
    async function withReport(env, run) {
        const root = mkdtempSync(join(tmpdir(), 'ci-badge-report-'));
        const snapshot = join(root, 'snapshot.json');
        const summary = join(root, 'summary.md');
        try {
            await run({ ...env, CI_BADGE_METRICS_FILE: snapshot, GITHUB_STEP_SUMMARY: summary },
                () => JSON.parse(readFileSync(snapshot, 'utf8')), () => readFileSync(summary, 'utf8'));
        } finally { rmSync(root, { recursive: true, force: true }); }
    }
    for (const [type, name] of [['branch', 'dependabot/npm_and_yarn/develop/vite-8.4.2'],
        ['branch', 'develop/feature'], ['branch', 'release/1.2'], ['tag', 'main']]) {
        it(`reports ${type} ${name} without publishing SVGs`, () => withReport({
            ...makeEnv({ publish: { result: 'skipped' } }), GITHUB_REF_TYPE: type, GITHUB_REF_NAME: name
        }, async (env, snapshot, summary) => {
            const calls = [];
            const publication = await reportBadges(env, async (method, endpoint) => {
                calls.push([method, endpoint]);
                return { tag_name: '1.2.0' };
            });
            assert.match(publication.status, /not applicable/);
            assert.deepEqual(calls, [['GET', 'repos/bruxless/test/releases/latest']]);
            const data = snapshot();
            assert.equal(data.published, false);
            assert.equal(data.metrics.branch, name);
            assert.equal(data.metrics.badges['unit-tests'].value, '5/5');
            assert.equal(data.metrics.badges.coverage.value, '85.0%');
            assert.equal(data.metrics.badges['trivy-dependencies'].color, 'green');
            assert.match(summary(), /Unit Tests.*5\/5/);
            assert.match(summary(), /Badge publication: not applicable/);
            assert.doesNotMatch(summary(), /!\[|\/raw\/|\| Badge \|/);
        }));
    }
    it('preserves local results when publication is refused', () => withReport(makeEnv(), async (env, snapshot, summary) => {
        await assert.rejects(reportBadges(env, async (_method, endpoint) =>
            endpoint.endsWith('/releases/latest') ? { tag_name: '1.2.0' } : { private: false }), /private repository/);
        assert.equal(snapshot().published, false);
        assert.equal(snapshot().metrics.badges.coverage.value, '85.0%');
        assert.match(summary(), /Badge publication: failed/);
    }));
    it('retains the current result even when release metadata cannot be retrieved', () => withReport({
        ...makeEnv(), GITHUB_REF_NAME: 'feature/test'
    }, async (env, snapshot, summary) => {
        await reportBadges(env, async () => { throw new Error('API unavailable'); });
        assert.equal(snapshot().metrics.badges.release.value, 'Unknown');
        assert.match(summary(), /Unit Tests.*5\/5/);
    }));
});

describe('Private branch publication', () => {
    function mockApi({ existing = false, previous = null, source = 'source', conflict = false } = {}) {
        const calls = [];
        let conflictPending = conflict;
        const api = async (method, endpoint, body) => {
            calls.push({ method, endpoint, body });
            if (method === 'GET' && endpoint.includes('/git/ref/heads/develop')) return { object: { sha: source } };
            if (method === 'GET' && endpoint.includes('/git/ref/heads/ci-badges')) {
                if (existing) return { object: { sha: 'parent' } };
                throw Object.assign(new Error('not found'), { status: 404 });
            }
            if (method === 'GET' && endpoint.includes('/contents/')) {
                if (previous) return { content: Buffer.from(JSON.stringify(previous)).toString('base64') };
                throw Object.assign(new Error('not found'), { status: 404 });
            }
            if (method === 'GET' && endpoint.includes('/git/commits/')) return { tree: { sha: 'base-tree' } };
            if (method === 'POST' && endpoint.endsWith('/git/trees')) return { sha: body.tree[0].type === 'blob' ? 'directory-tree' : 'root-tree' };
            if (method === 'POST' && endpoint.endsWith('/git/commits')) return { sha: badgeCommit };
            if ((method === 'POST' && endpoint.endsWith('/git/refs')) || method === 'PATCH') {
                if (conflictPending) { conflictPending = false; existing = true; throw Object.assign(new Error('conflict'), { status: 422 }); }
                return {};
            }
            throw new Error(`Unexpected request: ${method} ${endpoint}`);
        };
        return { calls, api };
    }
    it('publishes the enabled develop report and marks its local snapshot published', async () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-badge-publish-'));
        const snapshot = join(root, 'snapshot.json');
        const summary = join(root, 'summary.md');
        const env = { ...makeEnv(), CI_BADGE_METRICS_FILE: snapshot, GITHUB_STEP_SUMMARY: summary };
        const mock = mockApi();
        try {
            const api = async (method, endpoint, body) => {
                if (endpoint === 'repos/bruxless/test/releases/latest') return { tag_name: '1.2.0' };
                if (endpoint === 'repos/bruxless/test') return { private: true };
                return mock.api(method, endpoint, body);
            };
            assert.deepEqual(await reportBadges(env, api), { status: 'published', commitSha: badgeCommit });
            assert.equal(JSON.parse(readFileSync(snapshot, 'utf8')).published, true);
            assert.ok(readFileSync(summary, 'utf8').includes(`/raw/${badgeCommit}/develop/unit-tests.svg`));
            assert.ok(mock.calls.some(call => call.method === 'POST' && call.endpoint.endsWith('/git/refs')));
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it('creates a new branch with a root commit', async () => {
        const mock = mockApi();
        assert.deepEqual(await publishBadges(collectBadges(makeEnv()), mock.api), { status: 'published', commitSha: badgeCommit });
        assert.deepEqual(mock.calls.find(call => call.method === 'POST' && call.endpoint.endsWith('/git/commits')).body.parents, []);
        assert.deepEqual(mock.calls.at(-1).body, { ref: 'refs/heads/ci-badges', sha: badgeCommit });
    });
    it('preserves the other branch and updates without force', async () => {
        const mock = mockApi({ existing: true });
        assert.deepEqual(await publishBadges(collectBadges(makeEnv()), mock.api), { status: 'published', commitSha: badgeCommit });
        const root = mock.calls.find(call => call.body?.base_tree);
        assert.deepEqual(root.body, { base_tree: 'base-tree', tree: [{ path: 'develop', mode: '040000', type: 'tree', sha: 'directory-tree' }] });
        assert.deepEqual(mock.calls.at(-1).body, { sha: badgeCommit, force: false });
    });
    it('retries a concurrent branch creation using the newly available tree', async () => {
        const mock = mockApi({ conflict: true });
        assert.deepEqual(await publishBadges(collectBadges(makeEnv()), mock.api, async () => {}), { status: 'published', commitSha: badgeCommit });
        assert.ok(mock.calls.some(call => call.body?.base_tree === 'base-tree'));
        assert.equal(mock.calls.at(-1).method, 'PATCH');
    });
    it('skips stale source commits and older runs', async () => {
        const metrics = collectBadges(makeEnv());
        for (const options of [{ source: 'new-source' }, { existing: true, previous: { ...metrics, runAttempt: 2 } }]) {
            const mock = mockApi(options);
            assert.deepEqual(await publishBadges(metrics, mock.api), { status: 'superseded' });
            assert.ok(mock.calls.every(call => call.method === 'GET'));
        }
    });
});

describe('JUnit badge collection', () => {
    it('counts final Maven reports separately and excludes copied reports', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-junit-'));
        const script = fileURLToPath(new URL('../../ci/src/test-summary.py', import.meta.url));
        try {
            for (const [directory, test] of [['one/target/surefire-reports', '<testcase name="a"/>'], ['two/target/surefire-reports', '<testcase name="a"><skipped/></testcase>'], ['one/target/failsafe-reports', '<testcase name="b"><failure/></testcase>'], ['one/target/test-reports', '<testcase name="copy"/>']]) {
                mkdirSync(join(root, directory), { recursive: true });
                writeFileSync(join(root, directory, 'TEST-test.xml'), `<testsuites tests="100"><testsuite tests="100">${test}</testsuite></testsuites>`);
            }
            const output = join(root, 'output');
            execFileSync('python3', [script, 'maven', '--badge-metrics'], { cwd: root, env: { ...process.env, GITHUB_OUTPUT: output, UNIT_OUTCOME: 'success', INTEGRATION_OUTCOME: 'failure' } });
            const data = JSON.parse(readFileSync(output, 'utf8').trim().slice('test_metrics='.length));
            assert.equal(data.unit.total, 2);
            assert.equal(data.unit.passed, 1);
            assert.equal(data.unit.skipped, 1);
            assert.equal(data.integration.total, 1);
            assert.equal(data.integration.failed, 1);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it('finds shared Maven reports despite a native Failsafe summary directory and deduplicates per module', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-junit-shared-'));
        const script = fileURLToPath(new URL('../../ci/src/test-summary.py', import.meta.url));
        try {
            function report(module, directory, name, total, skipped = 0) {
                const target = join(root, module, 'target', directory);
                mkdirSync(target, { recursive: true });
                const cases = Array.from({ length: total }, (_, index) => `<testcase name="case${index}">${index < skipped ? '<skipped/>' : ''}</testcase>`).join('');
                writeFileSync(join(target, `TEST-com.example.${name}.xml`), `<testsuite>${cases}</testsuite>`);
            }
            for (const name of ['FirstTest', 'SecondTest', 'ThirdTest']) report('api', 'test-reports', name, 5);
            report('service', 'test-reports', 'FirstTest', 9);
            report('service', 'test-reports', 'DetectorTest', 5);
            report('service', 'test-reports', 'ControllerTest', 11);
            report('service', 'test-reports', 'ManualTest', 1, 1);
            report('service', 'test-reports', 'SenderTest', 1);
            report('service', 'test-reports', 'DetectorIT', 9);
            const failsafe = join(root, 'service/target/failsafe-reports');
            mkdirSync(failsafe, { recursive: true });
            writeFileSync(join(failsafe, 'failsafe-summary.xml'), '<failsafe-summary/>');
            const output = join(root, 'output');
            const env = { ...process.env, GITHUB_OUTPUT: output, UNIT_OUTCOME: 'success', INTEGRATION_OUTCOME: 'success' };
            const collect = () => {
                writeFileSync(output, '');
                execFileSync('python3', [script, 'maven', '--badge-metrics'], { cwd: root, env });
                return JSON.parse(readFileSync(output, 'utf8').trim().slice('test_metrics='.length));
            };
            const expected = {
                unit: { total: 42, passed: 41, failed: 0, errors: 0, skipped: 1, reports: 8, unreadable: 0, outcome: 'success' },
                integration: { total: 9, passed: 9, failed: 0, errors: 0, skipped: 0, reports: 1, unreadable: 0, outcome: 'success' }
            };
            assert.deepEqual(collect(), expected);
            // A native report overrides only its own copy, not other shared reports.
            report('service', 'surefire-reports', 'FirstTest', 9);
            report('service', 'failsafe-reports', 'DetectorIT', 9);
            assert.deepEqual(collect(), expected);
            const summary = execFileSync('python3', [script, 'maven'], { cwd: root, env: { ...env, GITHUB_STEP_SUMMARY: join(root, 'summary.md') }, encoding: 'utf8' });
            assert.match(summary, /Total: 51 tests, 0 failures, 0 errors, 1 skipped/);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it('merges stage snapshots without rereading deleted reports or counting repeated unit tests', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-junit-snapshots-'));
        const script = fileURLToPath(new URL('../../ci/src/test-summary.py', import.meta.url));
        try {
            const output = join(root, 'output');
            const target = join(root, 'service/target/test-reports');
            mkdirSync(target, { recursive: true });
            const run = (flag, env) => {
                writeFileSync(output, '');
                execFileSync('python3', [script, 'maven', flag], { cwd: root, env: { ...process.env, GITHUB_OUTPUT: output, ...env } });
                return readFileSync(output, 'utf8').trim().slice('test_metrics='.length);
            };
            writeFileSync(join(target, 'TEST-com.example.UnitTest.xml'), '<testsuite><testcase name="a"/><testcase name="b"><skipped/></testcase></testsuite>');
            const unit = run('--badge-metrics', { UNIT_OUTCOME: 'success' });
            // The integration lifecycle reruns unit tests and adds its own report.
            writeFileSync(join(target, 'TEST-com.example.UnitTest.xml'), '<testsuite><testcase name="a"/><testcase name="b"/></testsuite>');
            writeFileSync(join(target, 'TEST-com.example.ServiceIT.xml'), '<testsuite><testcase name="c"><failure/></testcase></testsuite>');
            const integration = run('--badge-metrics', { INTEGRATION_OUTCOME: 'failure' });
            rmSync(target, { recursive: true, force: true });
            const merged = JSON.parse(run('--merge-badge-metrics', { UNIT_METRICS: unit, INTEGRATION_METRICS: integration, UNIT_OUTCOME: 'success', INTEGRATION_OUTCOME: 'failure' }));
            assert.deepEqual(merged.unit, { total: 2, passed: 1, failed: 0, errors: 0, skipped: 1, reports: 1, unreadable: 0, outcome: 'success' });
            assert.deepEqual(merged.integration, { total: 1, passed: 0, failed: 1, errors: 0, skipped: 0, reports: 1, unreadable: 0, outcome: 'failure' });
            const skipped = JSON.parse(run('--merge-badge-metrics', { UNIT_METRICS: unit, INTEGRATION_METRICS: '', UNIT_OUTCOME: 'failure', INTEGRATION_OUTCOME: 'skipped' }));
            assert.equal(testBadge('Unit Tests', skipped.unit).color, 'red');
            assert.equal(testBadge('Integration Tests', skipped.integration).value, 'Not run');
            const missing = JSON.parse(run('--merge-badge-metrics', { UNIT_METRICS: '', INTEGRATION_METRICS: '', UNIT_OUTCOME: 'success', INTEGRATION_OUTCOME: 'cancelled' }));
            assert.equal(testBadge('Unit Tests', missing.unit).value, 'Unknown');
            assert.equal(testBadge('Integration Tests', missing.integration).value, 'Cancelled');
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it('separates npm unit and Cypress reports and flags invalid XML', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-junit-'));
        const script = fileURLToPath(new URL('../../ci/src/test-summary.py', import.meta.url));
        try {
            for (const [directory, filename, content] of [['unit', 'junit.xml', '<testsuite><testcase name="a"/></testsuite>'], ['cypress', 'junit-1.xml', '<testsuite><testcase name="b"><error/></testcase></testsuite>'], ['cypress', 'junit-2.xml', '<broken']]) {
                const target = join(root, 'target/tests', directory);
                mkdirSync(target, { recursive: true });
                writeFileSync(join(target, filename), content);
            }
            const output = join(root, 'output');
            execFileSync('python3', [script, 'npm', '--badge-metrics'], { cwd: root, env: { ...process.env, GITHUB_OUTPUT: output, UNIT_OUTCOME: 'success', INTEGRATION_OUTCOME: 'failure' } });
            const data = JSON.parse(readFileSync(output, 'utf8').trim().slice('test_metrics='.length));
            assert.equal(data.unit.passed, 1);
            assert.equal(data.integration.errors, 1);
            assert.equal(data.integration.unreadable, 1);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});

describe('Sonar metrics', () => {
    it('accepts only current measures and rejects superseded ones', async () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-sonar-'));
        try {
            const report = join(root, 'report-task.txt');
            writeFileSync(report, 'ceTaskId=task\n');
            const env = { SONAR_REPORT: report, SONAR_PROJECT: 'project', SONAR_HOST: 'https://sonarcloud.io', SONAR_TOKEN: 'test-token', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', GITHUB_SHA: 'source' };
            for (const superseded of [false, true]) {
                let latestCalls = 0;
                const request = async (url, options) => {
                    assert.equal(url.host, 'sonarcloud.io');
                    assert.equal(options.headers.Authorization, 'Bearer test-token');
                    if (url.pathname === '/api/measures/component') {
                        const keys = url.searchParams.get('metricKeys').split(',');
                        assert.ok(keys.includes('new_lines_to_cover'));
                        assert.ok(keys.includes('new_uncovered_lines'));
                    }
                    const data = {
                        '/api/ce/task': { task: { status: 'SUCCESS', analysisId: 'analysis' } },
                        '/api/qualitygates/project_status': { projectStatus: { status: 'OK' } },
                        '/api/measures/component': { component: { measures: [{ metric: 'coverage', value: '85.5' }, { metric: 'new_coverage', period: { value: '90' } }, { metric: 'new_lines_to_cover', periods: [{ index: 1, value: '10' }] }, { metric: 'new_uncovered_lines', periods: [{ index: 1, value: '1' }] }] } }
                    };
                    if (url.pathname === '/api/project_analyses/search') data[url.pathname] = { analyses: [{ key: superseded && ++latestCalls === 2 ? 'new-analysis' : 'analysis', revision: 'source' }] };
                    return { ok: true, json: async () => data[url.pathname] };
                };
                const metrics = await collectSonar(env, request, async () => {});
                assert.equal(metrics.qualityGate, 'OK');
                assert.equal(metrics.coverage, superseded ? undefined : 85.5);
                assert.equal(metrics.new_coverage, superseded ? undefined : 90);
                assert.equal(metrics.new_lines_to_cover, superseded ? undefined : 10);
                assert.equal(metrics.new_uncovered_lines, superseded ? undefined : 1);
            }
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});
