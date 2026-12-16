import { clean } from './reporting.js';

/** Use only confirmed pushes from this run and attempt, including partial publication. */
export function publicationMetrics(job, env) {
    const result = job?.result || 'unknown';
    if (result === 'skipped') return { status: 'not run', images: [], charts: [] };
    let record;
    try { record = JSON.parse(job?.outputs?.publication_metrics || 'null'); } catch { return { status: 'unknown' }; }
    if (!record || record.repository !== env.GITHUB_REPOSITORY || record.gitSha !== env.GITHUB_SHA ||
        String(record.runId) !== env.GITHUB_RUN_ID || String(record.runAttempt) !== env.GITHUB_RUN_ATTEMPT ||
        record.version !== env.PROJECT_VERSION || !Array.isArray(record.images) || !Array.isArray(record.charts)) return { status: 'unknown' };
    const valid = item => item && typeof item.name === 'string' && typeof item.repository === 'string' && typeof item.tag === 'string' && /^sha256:[a-f0-9]{64}$/.test(item.digest);
    if (![...record.images, ...record.charts].every(valid)) return { status: 'unknown' };
    return { status: result === 'success' ? 'success' : 'possibly partial', images: record.images, charts: record.charts };
}

const cell = value => clean(value).replace(/[&<>|`*_\\\[\]]/g, char => `&#${char.charCodeAt(0)};`);
export function renderPublication(publication) {
    const lines = ['## 📦 Published artifacts', '', `- Publication record: ${publication.status}`, ''];
    const rows = [...(publication.images || []).map(item => ['Docker', item]), ...(publication.charts || []).map(item => ['Helm', item])];
    if (rows.length) {
        lines.push('| Type | Published reference | Registry digest |', '| --- | --- | --- |');
        for (const [type, item] of rows) lines.push(`| ${type} | ${cell(item.tag)} | ${cell(item.digest)} |`);
    } else lines.push('No confirmed registry push in the available record.');
    return lines.join('\n') + '\n\n';
}
