import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { retryHttp } from './retry-http.js';

const metricKeys = ['coverage', 'new_coverage', 'new_lines_to_cover', 'new_uncovered_lines', 'security_rating', 'reliability_rating',
    'sqale_rating', 'duplicated_lines_density', 'sqale_index'];

/** Read only the analysis produced by this run; never substitute an older analysis. */
export async function collectSonar(env, request = fetch, pause = delay) {
    const properties = Object.fromEntries(readFileSync(env.SONAR_REPORT, 'utf8').split(/\r?\n/)
        .filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    if (!properties.ceTaskId || !env.SONAR_PROJECT || !env.SONAR_TOKEN) throw new Error('Missing Sonar analysis metadata');
    const host = new URL(env.SONAR_HOST);
    if (host.protocol !== 'https:' || host.username || host.password) throw new Error('Invalid Sonar host');
    async function api(path, params) {
        const url = new URL(path, host);
        url.search = new URLSearchParams(params);
        const response = await retryHttp(() => request(url, {
            headers: { Authorization: `Bearer ${env.SONAR_TOKEN}` },
            signal: AbortSignal.timeout(10000), redirect: 'error'
        }), { pause });
        if (!response.ok) throw new Error(`Sonar API ${path}: HTTP ${response.status}`);
        return response.json();
    }
    let task;
    for (let attempt = 0; attempt < 8; attempt++) {
        task = (await api('/api/ce/task', { id: properties.ceTaskId })).task;
        if (task?.status === 'SUCCESS') break;
        if (!['PENDING', 'IN_PROGRESS'].includes(task?.status)) throw new Error('Sonar analysis not successful');
        if (attempt < 7) await pause(3000);
    }
    if (task?.status !== 'SUCCESS' || !task.analysisId) throw new Error('Sonar analysis not yet available');
    const { analysisId } = task;
    const scope = { project: env.SONAR_PROJECT, branch: env.GITHUB_REF_NAME, ps: '1' };
    const gate = await api('/api/qualitygates/project_status', { analysisId });
    const dashboard = new URL('/dashboard', host);
    dashboard.search = new URLSearchParams({ id: env.SONAR_PROJECT, branch: env.GITHUB_REF_NAME });
    const result = { analysisId, qualityGate: gate.projectStatus?.status ?? null, dashboardUrl: dashboard.href };
    // The measures API returns the latest analysis of a branch, not an arbitrary analysis ID.
    // Check both sides of the request so concurrent scans cannot silently supply older/newer data.
    try {
        const isCurrent = async () => {
            const analysis = (await api('/api/project_analyses/search', scope)).analyses?.[0];
            return analysis?.key === analysisId && (!analysis.revision || !env.GITHUB_SHA || analysis.revision === env.GITHUB_SHA);
        };
        if (!await isCurrent()) return result;
        const data = await api('/api/measures/component', {
            component: env.SONAR_PROJECT, branch: env.GITHUB_REF_NAME, metricKeys: metricKeys.join(',')
        });
        if (!await isCurrent()) return result;
        for (const measure of data.component?.measures ?? []) {
            if (!metricKeys.includes(measure.metric)) continue;
            const value = measure.value ?? measure.period?.value ?? measure.periods?.[0]?.value;
            if (value != null && String(value).trim() !== '' && Number.isFinite(Number(value))) result[measure.metric] = Number(value);
        }
    } catch (error) {
        console.warn(`Sonar measures unavailable: ${error.message}`);
    }
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const metrics = await collectSonar(process.env);
        appendFileSync(process.env.GITHUB_OUTPUT, `sonar_metrics=${JSON.stringify(metrics)}\n`);
    } catch (error) {
        console.warn(`Sonar badge metrics unavailable: ${error.message}`);
        // Missing optional badge data is not a scanner or quality gate failure.
    }
}
