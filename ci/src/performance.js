import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { clean, annotation } from './reporting.js';

const duration = (start, end) => {
    const a = Date.parse(start), b = Date.parse(end);
    return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
};
const time = seconds => seconds == null ? '—' : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
const cell = value => clean(value).replace(/[&<>|`*_\\\[\]]/g, char => `&#${char.charCodeAt(0)};`);

/** Measure only the current attempt; unfinished jobs are explicitly partial. */
export function measurePerformance(jobs, now = new Date().toISOString()) {
    const rows = jobs.map(job => {
        const running = job.status === 'in_progress';
        const skipped = job.conclusion === 'skipped';
        return {
            name: job.name, status: job.conclusion || job.status,
            seconds: skipped ? null : duration(job.started_at, running ? now : job.completed_at),
            partial: running,
            steps: (job.steps || []).filter(step => step.status === 'completed' && step.conclusion !== 'skipped').map(step => ({ name: step.name, seconds: duration(step.started_at, step.completed_at) }))
        };
    });
    const starts = jobs.filter(job => job.conclusion !== 'skipped').map(job => Date.parse(job.started_at)).filter(Number.isFinite);
    return {
        sampledAt: now, jobs: rows,
        elapsedSeconds: starts.length ? duration(new Date(Math.min(...starts)).toISOString(), now) : null,
        observedJobSeconds: rows.some(row => row.seconds != null) ? rows.reduce((sum, row) => sum + (row.seconds ?? 0), 0) : null
    };
}

export function renderPerformance(metrics) {
    const lines = ['## ⏱️ Pipeline Performance', '', `- Elapsed since first job started: ${time(metrics.elapsedSeconds)}`, `- Observed cumulative job time: ${time(metrics.observedJobSeconds)}`, '- Snapshot taken during Finalize; running jobs are partial. Job time is not billed runner minutes.', '', '| Job | Result | Duration |', '| --- | --- | ---: |'];
    for (const job of metrics.jobs) lines.push(`| ${cell(job.name)} | ${cell(job.status)} | ${time(job.seconds)}${job.partial ? ' (partial)' : ''} |`);
    const steps = metrics.jobs.flatMap(job => job.steps.map(step => ({ ...step, job: job.name }))).filter(step => step.seconds != null).sort((a, b) => b.seconds - a.seconds).slice(0, 10);
    if (steps.length) {
        lines.push('', '### Slowest completed steps', '', '| Job / Step | Duration |', '| --- | ---: |');
        for (const step of steps) lines.push(`| ${cell(step.job)} / ${cell(step.name)} | ${time(step.seconds)} |`);
    }
    return lines.join('\n') + '\n\n';
}

export function collectPerformance(env, api = endpoint => execFileSync('gh', ['api', '--paginate', '--slurp', endpoint], { encoding: 'utf8', timeout: 30000 })) {
    const endpoint = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
    const pages = JSON.parse(api(endpoint));
    if (!Array.isArray(pages) || !pages.length || pages.some(page => !Array.isArray(page.jobs))) throw new Error('Invalid jobs response');
    const jobs = [...new Map(pages.flatMap(page => page.jobs).map(job => [job.id, job])).values()];
    return measurePerformance(jobs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const performance = collectPerformance(process.env);
        if (process.env.CI_PERFORMANCE_FILE) writeFileSync(process.env.CI_PERFORMANCE_FILE, JSON.stringify(performance), { mode: 0o600 });
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderPerformance(performance));
    } catch (error) {
        annotation('warning', `Performance reporting unavailable: ${error.message}`);
    }
}
