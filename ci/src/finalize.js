import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { publicationMetrics, renderPublication } from './publication.js';
import { buildSlackMessage, jobLabel } from './slack.js';
import { retryHttp } from './retry-http.js';

/** Compute the overall result, ignoring optional skipped jobs. */
export function overallStatus(results, cancelled) {
    if (cancelled || results.some(([, result]) => result === 'cancelled')) return 'cancelled';
    if (results.some(([, result]) => result === 'failure')) return 'failure';
    return 'success';
}

/** Slack may return an API error even when the HTTP response is successful. */
export async function slack(method, body, token, request = fetch, retryOptions) {
    const send = () => request(`https://slack.com/api/${method}`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });
    // Updating a known message is idempotent. Never retry chat.postMessage blindly.
    const response = method === 'chat.update' ? await retryHttp(send, retryOptions) : await send();
    const result = await response.json();
    if (!response.ok || !result.ok) {
        throw Object.assign(new Error(`Slack ${method}: ${result.error || response.status}`), { code: result.error });
    }
    return result;
}

function cleanArtifacts(env) {
    const endpoint = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/artifacts`;
    const ids = execFileSync('gh', ['api', '--paginate', endpoint, '--jq', '.artifacts[] | select(.name | startswith("tmp-")) | .id'], { encoding: 'utf8', timeout: 30000 }).trim().split(/\s+/).filter(Boolean);
    for (const id of ids) execFileSync('gh', ['api', '--method', 'DELETE', `repos/${env.GITHUB_REPOSITORY}/actions/artifacts/${id}`], { timeout: 15000 });
}

/** Read only the current run's private badge snapshot, never a previous publication. */
export function readBadgeSnapshot(env, read = readFileSync) {
    if (env.CI_BADGES_ENABLED !== 'true' || !env.CI_BADGE_METRICS_FILE) return null;
    try {
        const snapshot = JSON.parse(read(env.CI_BADGE_METRICS_FILE, 'utf8'));
        const metrics = snapshot.metrics;
        if (metrics?.schemaVersion !== 1 || metrics.repository !== env.GITHUB_REPOSITORY ||
            metrics.branch !== env.GITHUB_REF_NAME || metrics.commit !== env.GITHUB_SHA ||
            metrics.runId !== env.GITHUB_RUN_ID || metrics.runAttempt !== Number(env.GITHUB_RUN_ATTEMPT) ||
            !metrics.badges || typeof metrics.badges !== 'object') return null;
        return snapshot;
    } catch {
        return null;
    }
}

/** Finalize the CI; Slack and temporary artifact cleanup are best effort. */
export async function finalize(env, {
    cleanup = () => cleanArtifacts(env),
    writeSummary = text => appendFileSync(env.GITHUB_STEP_SUMMARY, text),
    notify = (method, body) => slack(method, body, env.SLACK_TOKEN),
    warn = text => console.warn(text)
} = {}) {
    const jobs = JSON.parse(env.RESULTS);
    const results = Object.entries(jobs).map(([name, job]) => [name, job.result]);
    let status = overallStatus(results, env.CI_CANCELLED === 'true');
    const failures = [];

    function recordFailure(error) {
        failures.push(error.message);
        if (!results.some(([name]) => name === 'finalize')) results.push(['finalize', 'failure']);
        if (status === 'success') status = 'failure';
    }

    let artifactStatus = 'Retained if available for retry (one-day retention)';
    // Keep transfer artifacts for failed or cancelled runs so jobs can be retried.
    if (status === 'success') {
        try {
            await cleanup();
            artifactStatus = 'Cleanup completed';
        } catch (error) {
            artifactStatus = 'Cleanup incomplete; temporary artifacts may remain until expiration';
            warn(`Temporary artifact cleanup failed: ${error.message}`);
        }
    } else {
        console.log('Temporary artifacts retained for retry (one-day retention).');
    }

    try {
        const icons = { success: '✅', failure: '❌', cancelled: '⚠️', skipped: '⏭️' };
        const lines = results.map(([name, result]) => `| ${jobLabel(name)} | ${icons[result] ?? ''} ${result} |`);
        const failedJobs = results.filter(([, result]) => result === 'failure').map(([name]) => jobLabel(name));
        const publish = jobs.publish?.result ?? 'unknown';
        const overview = [
            `- Repository: ${env.GITHUB_REPOSITORY}`,
            `- Branch: ${env.GITHUB_REF_NAME}`,
            `- Version: ${env.PROJECT_VERSION || 'Not resolved'}`,
            `- Build: ${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_NUMBER}`,
            `- Publication job: ${publish}${publish === 'failure' ? ' (some artifacts may already have been published)' : ''}`,
            `- Temporary artifacts: ${artifactStatus}`,
            `- [Build logs and available artifacts](${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID})`
        ];
        await writeSummary(`## ${icons[status]} CI result: ${status}\n\n${overview.join('\n')}\n\n| Job | Result |\n| --- | --- |\n${lines.join('\n')}\n\n${failedJobs.length ? `Failed jobs: ${failedJobs.join(', ')}. See their step logs and job summaries for details.\n` : ''}`);
    } catch (error) {
        recordFailure(error);
    }

    try {
        await writeSummary(renderPublication(publicationMetrics(jobs.publish, env)));
    } catch (error) {
        warn(`Publication reporting unavailable: ${error.message}`);
    }

    const message = {
        repository: env.GITHUB_REPOSITORY,
        branch: env.GITHUB_REF_NAME,
        version: env.PROJECT_VERSION,
        runNumber: env.GITHUB_RUN_NUMBER,
        runAttempt: env.GITHUB_RUN_ATTEMPT,
        url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
        status,
        results
    };

    // Slack outages must never change the CI result or prevent the next notification.
    async function notifySafely(method, payload) {
        if (!env.SLACK_TOKEN || !payload.channel) return;
        try {
            await notify(method, payload);
        } catch (error) {
            warn(`Slack notification failed (${method}): ${error.message}`);
        }
    }

    // Keep release failure and cancellation notifications; update the CI message last.
    if (env.RELEASE_ENABLED === 'true') {
        await notifySafely('chat.postMessage', {
            channel: env.RELEASE_CHANNEL,
            ...buildSlackMessage({ ...message, release: true })
        });
    }
    const snapshot = readBadgeSnapshot(env);
    const badgesUrl = snapshot?.published === true && env.GITHUB_REF_TYPE === 'branch' && ['main', 'develop'].includes(env.GITHUB_REF_NAME)
        ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/tree/ci-badges/${env.GITHUB_REF_NAME}` : undefined;
    const payload = { channel: env.CI_CHANNEL, ...buildSlackMessage({ ...message, badges: snapshot?.metrics.badges, badgesUrl, sonarUrl: snapshot?.metrics.sonar?.dashboardUrl }) };
    if (env.SLACK_TS) {
        await notifySafely('chat.update', { ...payload, ts: env.SLACK_TS });
    } else {
        await notifySafely('chat.postMessage', payload);
    }

    if (failures.length) throw new Error(failures.join('\n'));
    return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await finalize(process.env);
}
