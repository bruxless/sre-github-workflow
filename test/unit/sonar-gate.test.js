import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkGate, gateTimeout, gateStatus, gateDisplay } from '../../ci/src/sonar-gate.js';
import { collectMetrics } from '../../ci/src/metrics.js';

async function runGate(responses, timeout = '1m') {
    const dir = mkdtempSync(join(tmpdir(), 'ci-gate-'));
    const report = join(dir, 'report-task.txt');
    writeFileSync(report, 'ceTaskId=task-1\nceTaskUrl=https://untrusted.example/api/ce/task?id=task-1\n');
    let elapsed = 0;
    const calls = [];
    const messages = [];
    try {
        const status = await checkGate({
            SONAR_REPORT: report, SONAR_HOST: 'https://sonarcloud.io', SONAR_TOKEN: 'secret', SONAR_GATE_TIMEOUT: timeout
        }, {
            now: () => elapsed, pause: async ms => { elapsed += ms; }, log: message => messages.push(message),
            request: async (url, options) => {
                expect(url.host).toBe('sonarcloud.io');
                expect(options.redirect).toBe('error');
                expect(options.headers.Authorization).toBe('Bearer secret');
                calls.push(url.pathname + url.search);
                const data = responses[Math.min(calls.length - 1, responses.length - 1)];
                if (typeof data === 'number') return { ok: false, status: data };
                return { ok: true, json: async () => data };
            }
        });
        return { status, elapsed, calls, messages };
    } finally { rmSync(dir, { recursive: true, force: true }); }
}
const task = status => ({ task: { status, analysisId: 'analysis-1' } });
const gate = status => ({ projectStatus: { status } });

describe('Sonar gate', () => {
    it('defaults to ten minutes and validates bounded overrides', () => {
        expect(gateTimeout()).toBe(600000);
        expect(gateTimeout('30m')).toBe(1800000);
        for (const value of ['0m', '31m', '600s', 'abc', '1.5m']) expect(() => gateTimeout(value)).toThrow();
    });
    it('waits for the submitted task then fetches its own analysis gate', async () => {
        const result = await runGate([task('PENDING'), task('IN_PROGRESS'), task('SUCCESS'), gate('OK')]);
        expect(result.status).toBe('PASSED');
        expect(result.elapsed).toBe(10000);
        expect(result.calls).toEqual([
            '/api/ce/task?id=task-1', '/api/ce/task?id=task-1', '/api/ce/task?id=task-1',
            '/api/qualitygates/project_status?analysisId=analysis-1'
        ]);
        expect(result.messages).toContain('Sonar background task: PENDING');
    });
    it('stops at the deadline without fetching a previous result', async () => {
        const result = await runGate([task('PENDING')]);
        expect(result.status).toBe('TIMEOUT');
        expect(result.elapsed).toBe(60000);
        expect(result.calls).toHaveLength(12);
        expect(result.messages.at(-1)).toContain('PENDING');
    });
    it('distinguishes rejection, compute failure and API failure', async () => {
        expect((await runGate([task('SUCCESS'), gate('ERROR')])).status).toBe('FAILED');
        expect((await runGate([task('SUCCESS'), gate('WARN')])).status).toBe('WARN');
        expect((await runGate([task('FAILED')])).status).toBe('ANALYSIS_ERROR');
        expect((await runGate([task('CANCELED')])).status).toBe('ANALYSIS_ERROR');
        expect((await runGate([503])).status).toBe('UNAVAILABLE');
        expect((await runGate([task('SUCCESS'), gate('NONE')])).status).toBe('UNAVAILABLE');
        expect((await runGate([503, task('SUCCESS'), gate('OK')])).status).toBe('PASSED');
    });
    it('does not replace enforced failure with metrics collected later', () => {
        expect(gateStatus({ gate_status: 'TIMEOUT' }, { qualityGate: 'OK' })).toBe('TIMEOUT');
        expect(gateStatus({ sonar_config_outcome: 'failure' })).toBe('CONFIG_ERROR');
        expect(gateStatus({ sonar_outcome: 'failure' })).toBe('ANALYSIS_ERROR');
        expect(gateStatus({ gate_outcome: 'failure' })).toBe('UNAVAILABLE');
        expect(gateStatus({}, {}, false)).toBe('DISABLED');
        expect(gateDisplay('TIMEOUT')).toEqual(['Timeout', 'orange']);
        const body = collectMetrics({ GITHUB_REPOSITORY: 'test/repo', GITHUB_REF_NAME: 'develop' },
            { 'maven-quality': { result: 'failure', outputs: { gate_status: 'TIMEOUT' } } }, { builder: 'maven' });
        expect(body).toContain('quality_gate_timeout=1');
        expect(body).not.toContain('quality_gate_passed=');
    });
});
