import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const env = process.env;

// Compute the overall result from the upstream jobs, including optional skipped jobs.
const jobs = JSON.parse(env.RESULTS);
const results = Object.entries(jobs).map(([name, job]) => [name, job.result]);
const status = results.some(([, result]) => result === 'cancelled') ? 'cancelled'
    : results.some(([, result]) => result === 'failure') ? 'failure' : 'success';
const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
const text = `${env.GITHUB_REPOSITORY} — ${status}\nBranch: ${env.GITHUB_REF_NAME}\nVersion: ${env.PROJECT_VERSION || 'unknown'}\n${results.map(([name, result]) => `${name}: ${result}`).join('\n')}\n${url}`;
appendFileSync(env.GITHUB_STEP_SUMMARY, `## CI result: ${status}\n\n| Job | Result |\n| --- | --- |\n${results.map(([name, result]) => `| ${name} | ${result} |`).join('\n')}\n`);

/** Slack may return an API error even when the HTTP response is successful. */
async function slack(method, body) {
    const response = await fetch(`https://slack.com/api/${method}`, {
        method: 'POST',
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

await attempt(() => env.SLACK_TS ? slack('chat.update', { channel: env.CI_CHANNEL, ts: env.SLACK_TS, text }) : slack('chat.postMessage', { channel: env.CI_CHANNEL, text }));
if (env.RELEASE_ENABLED === 'true') await attempt(() => slack('chat.postMessage', { channel: env.RELEASE_CHANNEL, text: `Release: ${text}` }));
// Keep transfer artifacts for failed or cancelled runs so downstream jobs can be retried.
// Their one-day retention is the fallback cleanup mechanism.
if (status === 'success') {
    await attempt(() => {
        const endpoint = `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/artifacts`;
        const ids = execFileSync('gh', ['api', '--paginate', endpoint, '--jq', '.artifacts[] | select(.name | startswith("tmp-")) | .id'], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean);
        for (const id of ids) execFileSync('gh', ['api', '--method', 'DELETE', `repos/${env.GITHUB_REPOSITORY}/actions/artifacts/${id}`]);
    });
} else {
    console.log('Temporary artifacts retained for retry (one-day retention).');
}
if (failures.length) throw new Error(failures.join('\n'));
