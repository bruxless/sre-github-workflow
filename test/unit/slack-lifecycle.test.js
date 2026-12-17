import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeSlack, readMessageIdentity, retrySlack } from '../../ci/src/slack-lifecycle.js';
import { finalize } from '../../ci/src/finalize.js';

const base = {
    GITHUB_REPOSITORY: 'bruxless/test', GITHUB_REF_NAME: 'develop', GITHUB_RUN_ID: '123',
    GITHUB_RUN_NUMBER: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_SERVER_URL: 'https://github.com',
    CI_CHANNEL: 'ci', SLACK_TOKEN: 'token'
};

async function withState(run) {
    const dir = mkdtempSync(join(tmpdir(), 'ci-slack-lifecycle-'));
    const env = { ...base, CI_SLACK_STATE: join(dir, 'message.json'), GITHUB_OUTPUT: join(dir, 'output') };
    try { await run(env); }
    finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('Slack lifecycle across attempts', () => {
    it('posts once, persists only identity, then updates on a full retry', () => withState(async env => {
        const notify = vi.fn().mockResolvedValue({ ts: '123.456' });
        expect(await initializeSlack(env, notify)).toBe('123.456');
        expect(notify.mock.calls[0][0]).toBe('chat.postMessage');
        expect(JSON.stringify(notify.mock.calls[0][1])).toContain('Attempt 1');
        expect(JSON.parse(readFileSync(env.CI_SLACK_STATE, 'utf8'))).toEqual({
            repository: 'bruxless/test', runId: '123', channel: 'ci', ts: '123.456'
        });
        expect(await initializeSlack({ ...env, GITHUB_RUN_ATTEMPT: '2' }, notify)).toBe('123.456');
        expect(notify.mock.calls[1][0]).toBe('chat.update');
        expect(notify.mock.calls[1][1].ts).toBe('123.456');
        expect(JSON.stringify(notify.mock.calls[1][1])).toContain('Attempt 2');
        expect(readFileSync(env.GITHUB_OUTPUT, 'utf8')).toContain('ts=123.456');
    }));
    it('does not trust state from another run, repo or channel', () => withState(async env => {
        writeFileSync(env.CI_SLACK_STATE, JSON.stringify({ repository: 'bruxless/other', runId: '123', channel: 'ci', ts: '123.456' }));
        expect(readMessageIdentity(env)).toBe('');
        const notify = vi.fn().mockResolvedValue({ ts: '123.789' });
        await initializeSlack({ ...env, GITHUB_RUN_ATTEMPT: '2' }, notify);
        expect(notify.mock.calls[0][0]).toBe('chat.postMessage');
    }));
    it('does not duplicate the original message on an ambiguous API failure', () => withState(async env => {
        const notify = vi.fn().mockResolvedValueOnce({ ts: '123.456' }).mockRejectedValueOnce(new Error('timeout'));
        await initializeSlack(env, notify);
        expect(await initializeSlack({ ...env, GITHUB_RUN_ATTEMPT: '2' }, notify)).toBe('123.456');
        expect(notify.mock.calls.map(([method]) => method)).toEqual(['chat.postMessage', 'chat.update']);
    }));
    it('replaces a deleted message during a full retry', () => withState(async env => {
        const notify = vi.fn().mockResolvedValueOnce({ ts: '123.456' })
            .mockRejectedValueOnce(Object.assign(new Error('deleted'), { code: 'message_not_found' }))
            .mockResolvedValueOnce({ ts: '123.789' });
        await initializeSlack(env, notify);
        expect(await initializeSlack({ ...env, GITHUB_RUN_ATTEMPT: '2' }, notify)).toBe('123.789');
        expect(readMessageIdentity(env)).toBe('123.789');
        expect(notify.mock.calls.map(([method]) => method)).toEqual(['chat.postMessage', 'chat.update', 'chat.postMessage']);
    }));
    it('updates rather than posts during partial retries, with no old result indicators', async () => {
        const notify = vi.fn();
        const env = { ...base, GITHUB_RUN_ATTEMPT: '2', SLACK_INIT_ATTEMPT: '1', SLACK_TS: '123.456' };
        await retrySlack(env, notify);
        await retrySlack(env, notify);
        expect(notify.mock.calls.map(([method]) => method)).toEqual(['chat.update', 'chat.update']);
        const payload = notify.mock.calls[0][1];
        expect(payload.ts).toBe('123.456');
        expect(payload.text).toContain('Build in progress');
        expect(payload.attachments[0].blocks).toHaveLength(2);
        expect(JSON.stringify(payload)).toContain('Attempt 2');
        expect(JSON.stringify(payload)).not.toMatch(/Failed|Coverage|Tests|Security/);
        const deps = { cleanup: vi.fn(), writeSummary: vi.fn(), notify, warn: vi.fn() };
        await finalize({ ...env, RESULTS: JSON.stringify({ 'maven-build': { result: 'success' } }) }, deps);
        expect(notify.mock.calls[2][0]).toBe('chat.update');
        expect(notify.mock.calls[2][1].ts).toBe(payload.ts);
        expect(notify.mock.calls[2][1].text).toContain('Build Succeeded');
        expect(JSON.stringify(notify.mock.calls[2][1])).toContain('Attempt 2');
    });
    it('skips first attempts, already initialized full retries and missing message identities', async () => {
        const notify = vi.fn();
        for (const change of [{ GITHUB_RUN_ATTEMPT: '1' }, { SLACK_INIT_ATTEMPT: '2' }, { SLACK_TS: '' }, { SLACK_TOKEN: '' }]) {
            expect(await retrySlack({ ...base, GITHUB_RUN_ATTEMPT: '2', SLACK_INIT_ATTEMPT: '1', SLACK_TS: '123.456', ...change }, notify)).toBe(false);
        }
        expect(notify).not.toHaveBeenCalled();
    });
});
