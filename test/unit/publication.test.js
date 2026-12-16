import { it } from 'vitest';
import assert from 'node:assert/strict';
import { publicationMetrics, renderPublication } from '../../ci/src/publication.js';
const env = { GITHUB_REPOSITORY: 'org/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', PROJECT_VERSION: '1.0.0' };
const image = { name: 'app', repository: 'registry/app', tag: 'registry/app:1.0.0', digest: `sha256:${'b'.repeat(64)}`, signature: 'signed' };
const chart = { ...image, name: 'chart', tag: 'registry/chart:1.0.0' };
const record = { repository: env.GITHUB_REPOSITORY, gitSha: env.GITHUB_SHA, runId: '123', runAttempt: '2', version: '1.0.0', images: [image], charts: [chart] };
const job = (result, value = record) => ({ result, outputs: { publication_metrics: JSON.stringify(value) } });
it('preserves confirmed image and chart digests', () => {
    const result = publicationMetrics(job('success'), env);
    assert.deepEqual(result, { status: 'success', images: [image], charts: [chart] });
    assert.match(renderPublication(result), /registry\/app:1.0.0/);
    assert.match(renderPublication(result), /sha256:/);
});
it('retains partial confirmed pushes but rejects stale and invalid records', () => {
    assert.equal(publicationMetrics(job('failure'), env).status, 'possibly partial');
    for (const change of [{ runAttempt: '1' }, { gitSha: 'wrong' }, { version: 'other' }, { images: [{ ...image, digest: 'bad' }] }]) {
        assert.deepEqual(publicationMetrics(job('success', { ...record, ...change }), env), { status: 'unknown' });
    }
    assert.equal(publicationMetrics({ result: 'skipped' }, env).status, 'not run');
    assert.equal(publicationMetrics({ result: 'success' }, env).status, 'unknown');
});
