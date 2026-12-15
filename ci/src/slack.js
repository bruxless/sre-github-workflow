import { builderRegistry } from './builder-registry.js';

// Display labels mirror the main workflow without changing technical job IDs.
const jobLabels = {
    'initialize': '⚙️ Initialize',
    'docker-build': '🔨 Docker · Build & Test',
    'docker-quality': '🛡️ Docker · Quality & Security',
    'helm-build': '🔨 Helm · Build & Test',
    'helm-quality': '🛡️ Helm · Quality & Security',
    'publish': '🚀 Publish Artifacts',
    'finalize': '🏁 Finalize',
};

/** Return a readable job label, falling back to the original ID. */
export function jobLabel(name) {
    if (Object.hasOwn(jobLabels, name)) return jobLabels[name];
    const match = /^([a-z][a-z0-9-]*)-(build|quality)$/.exec(name);
    if (match && Object.hasOwn(builderRegistry, match[1])) {
        const label = builderRegistry[match[1]].label;
        return match[2] === 'build' ? `🔨 ${label} · Build & Test` : `🛡️ ${label} · Quality & Security`;
    }
    return name;
}

const styles = {
    success: { icon: ':white_check_mark:', color: '#2EB67D', label: 'Succeeded' },
    failure: { icon: ':x:', color: '#E01E5A', label: 'Failed' },
    cancelled: { icon: ':warning:', color: '#ECB22E', label: 'Cancelled' }
};

// Escape dynamic values before inserting them into Slack mrkdwn.
function escape(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Build a compact Slack attachment with details only for unsuccessful jobs. */
export function buildSlackMessage({ repository, branch, version, runNumber, url, status, results = [], release = false }) {
    const { icon, color, label } = styles[status];
    const title = `${icon} *${release ? 'Release' : 'Build'} ${label}* · ${escape(repository)}`;
    const details = [
        `:herb: ${escape(branch)}`,
        version && `:package: ${escape(version)}`,
        `<${escape(url)}|Run #${escape(runNumber)}>`
    ].filter(Boolean).join('  ·  ');

    const problems = results.filter(([, result]) => result === 'failure' || result === 'cancelled');
    const blocks = [
        { type: 'section', text: { type: 'mrkdwn', text: title } },
        { type: 'context', elements: [{ type: 'mrkdwn', text: details }] }
    ];

    if (problems.length) {
        const text = problems.map(([name, result]) => `${styles[result].icon} ${escape(jobLabel(name))}`).join('  ·  ');
        blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
    }

    return {
        text: `${release ? 'Release' : 'Build'} ${label} — ${repository} (${branch})`,
        attachments: [{ color, blocks }]
    };
}
