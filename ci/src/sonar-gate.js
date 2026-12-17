import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { retryHttp } from './retry-http.js';
import { annotation } from './reporting.js';

export function gateTimeout(value = '10m') {
    if (!/^(?:[1-9]|[12][0-9]|30)m$/.test(value)) throw new Error('Sonar timeout must be between 1m and 30m');
    return Number.parseInt(value, 10) * 60000;
}

/** Poll only the submitted task, never the latest branch analysis. */
export async function checkGate(env, { request = fetch, pause = delay, now = Date.now, log = console.log } = {}) {
    let host, taskId, timeout;
    try {
        host = new URL(env.SONAR_HOST);
        if (host.protocol !== 'https:' || host.username || host.password || host.search || host.hash) throw new Error();
        taskId = /^ceTaskId=([^\r\n]+)$/m.exec(readFileSync(env.SONAR_REPORT, 'utf8'))?.[1]?.trim();
        if (!taskId || !env.SONAR_TOKEN) throw new Error();
        timeout = gateTimeout(env.SONAR_GATE_TIMEOUT);
    } catch {
        return 'CONFIG_ERROR';
    }
    const deadline = now() + timeout;
    let lastStatus;
    async function api(path, params) {
        const url = new URL(path, host);
        url.search = new URLSearchParams(params);
        const response = await retryHttp(async () => {
            const remaining = deadline - now();
            if (remaining <= 0) throw new Error('Deadline exceeded');
            return request(url, {
                headers: { Authorization: `Bearer ${env.SONAR_TOKEN}` },
                signal: AbortSignal.timeout(Math.min(10000, remaining)), redirect: 'error'
            });
        }, { now, pause: ms => pause(Math.min(ms, Math.max(0, deadline - now()))) });
        if (!response.ok) throw new Error(`Sonar API HTTP ${response.status}`);
        return response.json();
    }
    try {
        while (now() < deadline) {
            const task = (await api('/api/ce/task', { id: taskId })).task;
            if (task?.status !== lastStatus) {
                lastStatus = task?.status;
                log(`Sonar background task: ${['PENDING', 'IN_PROGRESS', 'SUCCESS', 'FAILED', 'CANCELED'].includes(lastStatus) ? lastStatus : 'UNKNOWN'}`);
            }
            if (['FAILED', 'CANCELED'].includes(lastStatus)) return 'ANALYSIS_ERROR';
            if (lastStatus === 'SUCCESS') {
                if (!task.analysisId) return 'UNAVAILABLE';
                const gate = (await api('/api/qualitygates/project_status', { analysisId: task.analysisId })).projectStatus;
                if (now() >= deadline) break;
                if (gate?.status === 'OK') return 'PASSED';
                if (gate?.status === 'WARN') return 'WARN';
                if (gate?.status === 'ERROR') {
                    for (const condition of gate.conditions ?? []) {
                        if (condition.status === 'ERROR') annotation('error', `Quality condition: ${condition.metricKey} (actual: ${condition.actualValue}, comparator: ${condition.comparator}, threshold: ${condition.errorThreshold})`);
                    }
                    return 'FAILED';
                }
                return 'UNAVAILABLE';
            }
            if (!['PENDING', 'IN_PROGRESS'].includes(lastStatus)) return 'UNAVAILABLE';
            await pause(Math.min(5000, Math.max(0, deadline - now())));
        }
    } catch {
        // Do not log request errors or bodies that could contain credentials.
        if (now() < deadline) return 'UNAVAILABLE';
    }
    log(`Quality gate timeout after ${timeout / 1000}s; last task state: ${lastStatus || 'UNKNOWN'}`);
    return 'TIMEOUT';
}

/** Prefer the enforced gate result over optional metrics collected later. */
export function gateStatus(outputs = {}, analysis = {}, enabled = true) {
    if (!enabled) return 'DISABLED';
    if (outputs.gate_status) return outputs.gate_status;
    if (outputs.sonar_config_outcome === 'failure') return 'CONFIG_ERROR';
    if (outputs.sonar_outcome === 'failure') return 'ANALYSIS_ERROR';
    if (outputs.gate_outcome === 'failure') return 'UNAVAILABLE';
    if (analysis.qualityGate) return ({ OK: 'PASSED', ERROR: 'FAILED', WARNING: 'WARN' })[analysis.qualityGate] || analysis.qualityGate;
    return outputs.gate_outcome === 'skipped' && outputs.sonar_outcome === 'success' ? 'NOT_RUN' : undefined;
}

export function gateDisplay(status) {
    return ({
        PASSED: ['Passed', 'green'], OK: ['Passed', 'green'],
        FAILED: ['Failed', 'red'], ERROR: ['Failed', 'red'],
        WARN: ['Warning', 'orange'], WARNING: ['Warning', 'orange'],
        TIMEOUT: ['Timeout', 'orange'], ANALYSIS_ERROR: ['Analysis Error', 'red'],
        CONFIG_ERROR: ['Configuration Error', 'red'], UNAVAILABLE: ['Unavailable', 'red'],
        DISABLED: ['Disabled', 'gray'], NOT_RUN: ['Not run', 'gray']
    })[status] || ['Unknown', 'gray'];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const status = await checkGate(process.env);
    appendFileSync(process.env.GITHUB_OUTPUT, `quality-gate-status=${status}\n`);
    const [label] = gateDisplay(status);
    if (status === 'PASSED') console.log('Quality Gate: Passed');
    else if (status === 'WARN') annotation('warning', 'Quality Gate: Warning');
    else {
        annotation('error', `Quality Gate: ${label}`);
        process.exitCode = 1;
    }
}
