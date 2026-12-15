import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildSlackMessage, jobLabel } from './slack.js';
const env = process.env;

// Compute the overall result from the upstream jobs, including optional skipped jobs.
const jobs = JSON.parse(env.RESULTS);
const results = Object.entries(jobs).map(([name, job]) => [name, job.result]);
let status = env.CI_CANCELLED === 'true' || results.some(([, result]) => result === 'cancelled') ? 'cancelled'
    : results.some(([, result]) => result === 'failure') ? 'failure' : 'success';
const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
const message = {
    repository: env.GITHUB_REPOSITORY,
    branch: env.GITHUB_REF_NAME,
    version: env.PROJECT_VERSION,
    runNumber: env.GITHUB_RUN_NUMBER,
    url,
    status,
    results
};

/** Slack may return an API error even when the HTTP response is successful. */
async function slack(method, body) {
    const response = await fetch(`https://slack.com/api/${method}`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: {
            Authorization: `Bearer ${env.SLACK_TOKEN}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(`Slack ${method}: ${result.error || response.status}`);
}
const failures = [];

// A Slack failure must not prevent artifact cleanup, or vice versa.
async function attempt(operation) {
    try {
        await operation();
    } catch (error) {
        failures.push(error.message);
    }
}

// Keep transfer artifacts for failed or cancelled runs so downstream jobs can be retried.
// Their one-day retention is the fallback cleanup mechanism.
if (status === 'success') {
    await attempt(() => {
        const endpoint = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/artifacts`;
        const ids = execFileSync('gh', ['api', '--paginate', endpoint, '--jq', '.artifacts[] | select(.name | startswith("tmp-")) | .id'], { encoding: 'utf8', timeout: 30000 }).trim().split(/\s+/).filter(Boolean);
        for (const id of ids) execFileSync('gh', ['api', '--method', 'DELETE', `repos/${env.GITHUB_REPOSITORY}/actions/artifacts/${id}`], { timeout: 15000 });
    });
} else {
    console.log('Temporary artifacts retained for retry (one-day retention).');
}
// Report cleanup failures before sending the terminal notification.
function reflectFinalizationFailure() {
    if (!failures.length || status !== 'success') return;
    status = 'failure';
    results.push(['finalize', 'failure']);
    message.status = status;
}
reflectFinalizationFailure();
await attempt(() => {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `## CI result: ${status}\n\n| Job | Result |\n| --- | --- |\n${results.map(([name, result]) => `| ${jobLabel(name)} | ${result} |`).join('\n')}\n`);
});
// Send the release notification first, then update the CI message as the final operation.
if (env.RELEASE_ENABLED === 'true') {
    await attempt(() => slack('chat.postMessage', {
        channel: env.RELEASE_CHANNEL,
        ...buildSlackMessage({ ...message, release: true })
    }));
}
reflectFinalizationFailure();
// Replace the initial attachment rather than adding a second CI message.
await attempt(() => {
    const payload = { channel: env.CI_CHANNEL, ...buildSlackMessage(message) };
    return env.SLACK_TS
        ? slack('chat.update', { ...payload, ts: env.SLACK_TS })
        : slack('chat.postMessage', payload);
});
if (failures.length) throw new Error(failures.join('\n'));
