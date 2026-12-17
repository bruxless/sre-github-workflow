import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSlackMessage } from '../../ci/src/slack.js';
import { finalize, readBadgeSnapshot } from '../../ci/src/finalize.js';

const badges = {
    'unit-tests': { value: '207/207', color: 'green' },
    'integration-tests': { value: '180/188 (8 skipped)', color: 'orange' },
    coverage: { value: '85.4%', color: 'green' },
    'new-coverage': { value: '66.7%', color: 'orange' },
    'quality-gate': { value: 'Failed', color: 'red' },
    eslint: { value: 'Passed', color: 'green' },
    'trivy-dependencies': { value: '0 HIGH / 0 CRITICAL', color: 'green' },
    'trivy-docker': { value: 'Not run', color: 'gray' },
    reliability: { value: 'A', color: 'green' }
};
const env = {
    RESULTS: JSON.stringify({ 'npm-quality': { result: 'failure' } }),
    GITHUB_REPOSITORY: 'bruxless/test', GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'develop', GITHUB_SHA: 'source',
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_RUN_NUMBER: '10', GITHUB_SERVER_URL: 'https://github.com',
    CI_BADGES_ENABLED: 'true', PROJECT_VERSION: '1.0.0', RELEASE_ENABLED: 'true',
    SLACK_TOKEN: 'token', CI_CHANNEL: 'ci', RELEASE_CHANNEL: 'release', SLACK_TS: '123.456'
};
const badgesUrl = 'https://github.com/bruxless/test/tree/ci-badges/develop';
const sonarUrl = 'https://sonarcloud.io/dashboard?id=project&branch=develop';
const metrics = { schemaVersion: 1, repository: env.GITHUB_REPOSITORY, branch: env.GITHUB_REF_NAME,
    commit: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, runAttempt: 2, badges, sonar: { dashboardUrl: sonarUrl } };
const message = { repository: env.GITHUB_REPOSITORY, branch: env.GITHUB_REF_NAME, version: env.PROJECT_VERSION,
    runNumber: env.GITHUB_RUN_NUMBER, url: 'https://github.com/bruxless/test/actions/runs/123', status: 'failure',
    results: [['npm-quality', 'failure']] };
const snapshot = { metrics, published: true };

function withSnapshot(data, run) {
    const root = mkdtempSync(join(tmpdir(), 'ci-slack-badges-'));
    const file = join(root, 'snapshot.json');
    writeFileSync(file, JSON.stringify(data));
    return Promise.resolve().then(() => run({ ...env, CI_BADGE_METRICS_FILE: file })).finally(() => rmSync(root, { recursive: true, force: true }));
}

async function notifyFinal(runEnv) {
    const calls = [];
    const status = await finalize(runEnv, { cleanup() {}, writeSummary() {}, notify(method, body) { calls.push({ method, body }); } });
    assert.equal(status, 'failure');
    assert.deepEqual(calls.map(call => call.method), ['chat.postMessage', 'chat.update']);
    return calls;
}

describe('Compact Slack badge notification', () => {
    it('reuses badge colors and values and omits inapplicable or detailed indicators', () => {
        const payload = buildSlackMessage({ ...message, badges, badgesUrl, sonarUrl });
        const blocks = payload.attachments[0].blocks;
        assert.equal(blocks.length, 5);
        assert.match(blocks[2].elements[0].text, /NPM · Quality/);
        const text = blocks[3].text.text;
        for (const expected of ['🧪 Tests', '🟢 Unit: *207/207*', '🟠 Integration: *180/188 (8 skipped)*', '🟠 New: *66.7%*', '🔴 Quality Gate: *Failed*', '⚪ Docker: *Not run*', '0 HIGH / 0 CRITICAL']) assert.ok(text.includes(expected), expected);
        assert.doesNotMatch(text, /Helm|Hadolint|Reliability/);
        assert.ok(blocks[4].elements[0].text.includes(`<${badgesUrl}|CI Badges>`));
        assert.ok(blocks[4].elements[0].text.includes('id=project&amp;branch=develop|SonarCloud>'));
    });
    it('leaves release notifications unchanged even when metrics are supplied', () => {
        assert.deepEqual(buildSlackMessage({ ...message, release: true, badges, badgesUrl, sonarUrl }), buildSlackMessage({ ...message, release: true }));
    });
    it('escapes dynamic text and ignores invalid links', () => {
        const blocks = buildSlackMessage({ ...message, badges: { coverage: { value: '<!channel> & test', color: 'invalid' } }, badgesUrl: 'javascript:alert(1)', sonarUrl: 'https://user:password@example.com' }).attachments[0].blocks;
        assert.equal(blocks.length, 4);
        assert.match(blocks[3].text.text, /⚪ Coverage: \*&lt;!channel&gt; &amp; test\*/);
    });
    it('adds metrics only to the final CI message and preserves notification order', () => withSnapshot(snapshot, async runEnv => {
        const calls = await notifyFinal(runEnv);
        assert.doesNotMatch(JSON.stringify(calls[0]), /207\/207|CI Badges/);
        assert.match(JSON.stringify(calls[1]), /207\/207|CI Badges/);
        assert.equal(calls[1].body.ts, env.SLACK_TS);
        assert.equal(calls[1].body.channel, env.CI_CHANNEL);
    }));
    it('retains the current metrics without a badge link when publication fails', () => withSnapshot({ ...snapshot, published: false }, async runEnv => {
        const calls = await notifyFinal(runEnv);
        assert.match(JSON.stringify(calls[1]), /207\/207/);
        assert.doesNotMatch(JSON.stringify(calls[1]), /CI Badges/);
    }));
    it('reports Dependabot metrics without linking to a published branch', async () => {
        const branch = 'dependabot/npm_and_yarn/develop/vite-8.4.2';
        const featureMetrics = { ...metrics, branch, sonar: { dashboardUrl: 'https://sonarcloud.io/dashboard?id=project&branch=' + encodeURIComponent(branch) } };
        for (const published of [false, true]) {
            await withSnapshot({ metrics: featureMetrics, published }, async runEnv => {
                const calls = await notifyFinal({ ...runEnv, GITHUB_REF_NAME: branch });
                const payload = JSON.stringify(calls[1]);
                assert.match(payload, /207\/207/);
                assert.match(payload, /85\.4%/);
                assert.match(payload, /SonarCloud/);
                assert.doesNotMatch(payload, /CI Badges/);
            });
        }
    });
    it('does not reuse snapshots from other runs, attempts, commits, repositories or branches', () => {
        for (const change of [{ runId: 'old' }, { runAttempt: 1 }, { commit: 'old' }, { repository: 'other' }, { branch: 'main' }]) {
            assert.equal(readBadgeSnapshot({ ...env, CI_BADGE_METRICS_FILE: 'file' }, () => JSON.stringify({ ...snapshot, metrics: { ...metrics, ...change } })), null);
        }
    });
    it('falls back to the original message when metrics are disabled or unavailable', () => withSnapshot(snapshot, async runEnv => {
        for (const change of [{ CI_BADGES_ENABLED: 'false' }, { CI_BADGE_METRICS_FILE: '' }, { CI_BADGE_METRICS_FILE: '/missing' }]) {
            const calls = await notifyFinal({ ...runEnv, ...change });
            assert.equal(calls[1].body.attachments[0].blocks.length, 3);
        }
        assert.equal(readBadgeSnapshot(runEnv, () => '{broken'), null);
    }));
});
