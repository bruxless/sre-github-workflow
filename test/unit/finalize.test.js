import { describe, expect, it, vi } from 'vitest';
import { finalize, overallStatus, slack } from '../../ci/src/finalize.js';

const env = {
    RESULTS: JSON.stringify({ 'maven-build': { result: 'success' }, 'docker-build': { result: 'skipped' } }),
    GITHUB_REPOSITORY: 'bruxless/test', GITHUB_REF_NAME: 'main', GITHUB_RUN_NUMBER: '1',
    GITHUB_RUN_ID: '123', GITHUB_SERVER_URL: 'https://github.com',
    PROJECT_VERSION: '1.0.0', RELEASE_ENABLED: 'true', SLACK_TS: '123.456',
    SLACK_TOKEN: 'token', CI_CHANNEL: 'ci', RELEASE_CHANNEL: 'release'
};

function dependencies() {
    return { cleanup: vi.fn(), writeSummary: vi.fn(), notify: vi.fn(), warn: vi.fn() };
}

describe('CI finalization', () => {
    it('ignores optional skipped jobs and prioritizes cancellation', () => {
        expect(overallStatus([['optional', 'skipped']], false)).toBe('success');
        expect(overallStatus([['build', 'failure']], false)).toBe('failure');
        expect(overallStatus([['build', 'failure']], true)).toBe('cancelled');
        expect(overallStatus([['build', 'cancelled']], false)).toBe('cancelled');
    });
    it('notifies Slack last and does not fail on Slack outages', async () => {
        const deps = dependencies();
        deps.notify.mockRejectedValue(new Error('offline'));
        expect(await finalize(env, deps)).toBe('success');
        expect(deps.notify).toHaveBeenCalledTimes(2);
        expect(deps.notify.mock.calls.map(([method]) => method)).toEqual(['chat.postMessage', 'chat.update']);
        expect(deps.cleanup.mock.invocationCallOrder[0]).toBeLessThan(deps.writeSummary.mock.invocationCallOrder[0]);
        expect(deps.writeSummary.mock.invocationCallOrder[0]).toBeLessThan(deps.notify.mock.invocationCallOrder[0]);
        expect(deps.warn).toHaveBeenCalledTimes(2);
    });
    it.each(['failure', 'cancelled'])('retains artifacts and reports release %s', async status => {
        const deps = dependencies();
        expect(await finalize({ ...env, RESULTS: JSON.stringify({ build: { result: status } }) }, deps)).toBe(status);
        expect(deps.cleanup).not.toHaveBeenCalled();
        expect(deps.notify.mock.calls[0][1].text).toContain(status === 'failure' ? 'Release Failed' : 'Release Cancelled');
    });
    it('posts a new CI message if initialization did not supply a timestamp', async () => {
        const deps = dependencies();
        await finalize({ ...env, SLACK_TS: '', RELEASE_ENABLED: 'false' }, deps);
        expect(deps.notify).toHaveBeenCalledTimes(1);
        expect(deps.notify.mock.calls[0][0]).toBe('chat.postMessage');
    });
    it('warns about cleanup failures without changing successful build status', async () => {
        const deps = dependencies();
        deps.cleanup.mockRejectedValue(new Error('cleanup failed'));
        expect(await finalize(env, deps)).toBe('success');
        expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'));
        expect(deps.notify.mock.calls[1][1].text).toContain('Build Succeeded');
    });
    it('skips Slack without credentials but still cleans up and reports the result', async () => {
        const deps = dependencies();
        expect(await finalize({ ...env, SLACK_TOKEN: '' }, deps)).toBe('success');
        expect(deps.notify).not.toHaveBeenCalled();
        expect(deps.cleanup).toHaveBeenCalled();
        expect(deps.writeSummary).toHaveBeenCalled();
    });
    it('skips only the unconfigured Slack destination', async () => {
        const deps = dependencies();
        expect(await finalize({ ...env, RELEASE_CHANNEL: '' }, deps)).toBe('success');
        expect(deps.notify).toHaveBeenCalledTimes(1);
        expect(deps.notify.mock.calls[0][0]).toBe('chat.update');
    });
    it('detects Slack API failures even with HTTP 200', async () => {
        await expect(slack('chat.update', {}, 'token', async () => ({ ok: true, json: async () => ({ ok: false, error: 'channel_not_found' }) }))).rejects.toThrow('channel_not_found');
    });
});
