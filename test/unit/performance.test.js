import { it } from 'vitest';
import assert from 'node:assert/strict';
import { measurePerformance, renderPerformance, collectPerformance } from '../../ci/src/performance.js';

const start = '2026-01-01T10:00:00Z';
const end = '2026-01-01T10:01:00Z';
const now = '2026-01-01T10:02:00Z';
const jobs = [
    { id: 1, name: 'Build | test', status: 'completed', conclusion: 'success', started_at: start, completed_at: end, steps: [{ name: 'Compile', status: 'completed', conclusion: 'success', started_at: start, completed_at: end }] },
    { id: 2, name: 'Docker', status: 'completed', conclusion: 'skipped', started_at: start, completed_at: start },
    { id: 3, name: 'Finalize', status: 'in_progress', started_at: end },
    { id: 4, name: 'Pending', status: 'queued' }
];
it('distinguishes elapsed time, job time, skipped and partial jobs', () => {
    const result = measurePerformance(jobs, now);
    assert.equal(result.elapsedSeconds, 120);
    assert.equal(result.observedJobSeconds, 120);
    assert.deepEqual(result.jobs.map(job => job.seconds), [60, null, 60, null]);
    assert.equal(result.jobs[2].partial, true);
    assert.match(renderPerformance(result), /Build &#124; test/);
    assert.match(renderPerformance(result), /Slowest completed steps/);
    assert.match(renderPerformance(result), /partial/);
});
it('requests only the current attempt and deduplicates paginated jobs', () => {
    const result = collectPerformance({ GITHUB_REPOSITORY: 'org/repo', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' }, endpoint => {
        assert.equal(endpoint, 'repos/org/repo/actions/runs/123/attempts/2/jobs?per_page=100');
        return JSON.stringify([{ jobs: jobs.slice(0, 2) }, { jobs: jobs.slice(1) }]);
    });
    assert.equal(result.jobs.length, 4);
});
it('does not fabricate timings from missing or invalid timestamps', () => {
    const result = measurePerformance([{ name: 'Invalid', status: 'completed', started_at: end, completed_at: start }], now);
    assert.equal(result.observedJobSeconds, null);
    assert.equal(result.jobs[0].seconds, null);
    assert.throws(() => collectPerformance({}, () => '{}'), /Invalid jobs response/);
});
