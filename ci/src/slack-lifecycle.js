import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { slack } from './finalize.js';
import { buildSlackMessage } from './slack.js';

const validTs = value => typeof value === 'string' && /^\d+\.\d+$/.test(value);

function progress(env) {
    return {
        channel: env.CI_CHANNEL,
        ...buildSlackMessage({
            repository: env.GITHUB_REPOSITORY,
            branch: env.GITHUB_REF_NAME,
            runNumber: env.GITHUB_RUN_NUMBER,
            runAttempt: env.GITHUB_RUN_ATTEMPT,
            url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
            status: 'progress'
        })
    };
}

/** A run-scoped artifact holds only the Slack message identity, never credentials. */
export function readMessageIdentity(env, read = readFileSync) {
    try {
        const data = JSON.parse(read(env.CI_SLACK_STATE, 'utf8'));
        if (data.repository === env.GITHUB_REPOSITORY && data.runId === env.GITHUB_RUN_ID &&
            data.channel === env.CI_CHANNEL && validTs(data.ts)) return data.ts;
    } catch { /* Missing or malformed state: initialization may create a new message. */ }
    return '';
}

/** Full attempts reuse the original message when its identity is still available. */
export async function initializeSlack(env, notify = (method, body) => slack(method, body, env.SLACK_TOKEN)) {
    if (!env.CI_CHANNEL || !env.SLACK_TOKEN) return '';
    let ts = Number(env.GITHUB_RUN_ATTEMPT) > 1 ? readMessageIdentity(env) : '';
    const payload = progress(env);
    if (ts) {
        try {
            await notify('chat.update', { ...payload, ts });
        } catch (error) {
            // Do not create duplicates on transient or ambiguous errors.
            if (error.code === 'message_not_found' || error.code === 'cant_update_message') ts = '';
            else console.warn(`Slack start update failed: ${error.message}`);
        }
    }
    const needsPersistence = !ts;
    if (!ts) {
        const result = await notify('chat.postMessage', payload);
        if (!validTs(result?.ts)) throw new Error('Slack did not return a valid message timestamp');
        ts = result.ts;
    }
    // Emit first, so Finalize can still update if saving the artifact fails.
    appendFileSync(env.GITHUB_OUTPUT, `ts=${ts}\n`);
    if (needsPersistence) {
        mkdirSync(dirname(env.CI_SLACK_STATE), { recursive: true });
        writeFileSync(env.CI_SLACK_STATE, JSON.stringify({
            repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, channel: env.CI_CHANNEL, ts
        }), { mode: 0o600 });
        appendFileSync(env.GITHUB_OUTPUT, 'save_identity=true\n');
    }
    return ts;
}

/** Partial retries may start in any job; each update is intentionally idempotent. */
export async function retrySlack(env, notify = (method, body) => slack(method, body, env.SLACK_TOKEN)) {
    if (!(Number(env.GITHUB_RUN_ATTEMPT) > 1) || env.SLACK_INIT_ATTEMPT === env.GITHUB_RUN_ATTEMPT ||
        !env.CI_CHANNEL || !env.SLACK_TOKEN || !validTs(env.SLACK_TS)) return false;
    await notify('chat.update', { ...progress(env), ts: env.SLACK_TS });
    return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        if (process.argv[2] === 'initialize') await initializeSlack(process.env);
        else if (process.argv[2] === 'retry') await retrySlack(process.env);
        else throw new Error('Unknown Slack lifecycle command');
    } catch (error) {
        console.warn(`Slack notification failed: ${error.message}`);
    }
}
