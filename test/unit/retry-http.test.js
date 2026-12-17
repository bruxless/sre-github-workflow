import { describe, it, expect, vi } from 'vitest';
import { retryHttp } from '../../ci/src/retry-http.js';
import { slack } from '../../ci/src/finalize.js';
import { githubApi } from '../../ci/src/badges.js';

const response = (status, wait = null) => ({
    status, ok: status === 200, headers: { get: () => wait },
    json: async () => ({ ok: status === 200 })
});

describe('bounded HTTP retries', () => {
    it('retries a transient response once, honoring a short Retry-After', async () => {
        const call = vi.fn().mockResolvedValueOnce(response(429, '3')).mockResolvedValue(response(200));
        const pause = vi.fn();
        expect((await retryHttp(call, { pause })).status).toBe(200);
        expect(pause).toHaveBeenCalledWith(3000);
        expect(call).toHaveBeenCalledTimes(2);
    });
    it('does not retry a long rate limit, authentication error or permanent issue', async () => {
        for (const result of [response(429, '660'), response(401), response(403), response(404)]) {
            const call = vi.fn().mockResolvedValue(result);
            const pause = vi.fn();
            expect(await retryHttp(call, { pause })).toBe(result);
            expect(call).toHaveBeenCalledTimes(1);
            expect(pause).not.toHaveBeenCalled();
        }
    });
    it('retries selected connection failures but not a certificate failure', async () => {
        const pause = vi.fn();
        const transient = Object.assign(new TypeError('network'), { cause: { code: 'ECONNRESET' } });
        const call = vi.fn().mockRejectedValueOnce(transient).mockResolvedValue(response(200));
        expect((await retryHttp(call, { pause })).status).toBe(200);
        const permanent = Object.assign(new TypeError('certificate'), { cause: { code: 'CERT_HAS_EXPIRED' } });
        const fail = vi.fn().mockRejectedValue(permanent);
        await expect(retryHttp(fail, { pause })).rejects.toBe(permanent);
        expect(fail).toHaveBeenCalledTimes(1);
    });
    it('does not retry beyond the second attempt', async () => {
        const call = vi.fn().mockResolvedValue(response(503));
        expect((await retryHttp(call, { pause: vi.fn() })).status).toBe(503);
        expect(call).toHaveBeenCalledTimes(2);
    });
    it('retries Slack update but never duplicates a new message', async () => {
        const update = vi.fn().mockResolvedValueOnce(response(503)).mockResolvedValue(response(200));
        await slack('chat.update', {}, 'token', update, { pause: vi.fn() });
        expect(update).toHaveBeenCalledTimes(2);
        const post = vi.fn().mockResolvedValue(response(503));
        await expect(slack('chat.postMessage', {}, 'token', post, { pause: vi.fn() })).rejects.toThrow();
        expect(post).toHaveBeenCalledTimes(1);
    });
});

it('only retries safe GitHub GET calls on transient server errors', async () => {
    const execute = vi.fn().mockReturnValueOnce({ status: 1, stderr: 'HTTP 503' }).mockReturnValue({ status: 0, stdout: '{}' });
    await expect(githubApi('GET', 'repo', undefined, { execute, pause: vi.fn() })).resolves.toEqual({});
    expect(execute).toHaveBeenCalledTimes(2);
    for (const [method, status] of [['POST', 503], ['GET', 429], ['GET', 403]]) {
        const failed = vi.fn().mockReturnValue({ status: 1, stderr: `HTTP ${status}` });
        await expect(githubApi(method, 'repo', undefined, { execute: failed, pause: vi.fn() })).rejects.toThrow();
        expect(failed).toHaveBeenCalledTimes(1);
    }
});
