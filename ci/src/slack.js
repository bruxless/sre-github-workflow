import { builderRegistry } from './builders.js';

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
    progress: { icon: ':hourglass_flowing_sand:', color: '#36A3EB', label: 'in progress' },
    success: { icon: ':white_check_mark:', color: '#2EB67D', label: 'Succeeded' },
    failure: { icon: ':x:', color: '#E01E5A', label: 'Failed' },
    cancelled: { icon: ':warning:', color: '#ECB22E', label: 'Cancelled' }
};

// Escape dynamic values before inserting them into Slack mrkdwn.
function escape(value) {
    return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const badgeIcons = { green: '🟢', orange: '🟠', red: '🔴', gray: '⚪', blue: '🔵' };
const badgeGroups = [
    ['🧪 Tests', [['unit-tests', 'Unit'], ['integration-tests', 'Integration']]],
    ['📊 Quality', [['coverage', 'Coverage'], ['new-coverage', 'New'], ['quality-gate', 'Quality Gate'], ['eslint', 'ESLint']]],
    ['🛡️ Security', [['trivy-dependencies', 'Dependencies'], ['trivy-docker', 'Docker'], ['trivy-helm', 'Helm'], ['hadolint', 'Hadolint']]]
];

/** Reuse the SVG badge values and colors in a compact native Slack section. */
export function buildBadgeBlocks(badges, badgesUrl, sonarUrl) {
    if (!badges) return [];
    const groups = badgeGroups.flatMap(([heading, entries]) => {
        const fields = entries.flatMap(([key, label]) => {
            const badge = badges[key];
            if (!badge || typeof badge.value !== 'string') return [];
            return [`${badgeIcons[badge.color] ?? '⚪'} ${label}: *${escape(badge.value)}*`];
        });
        return fields.length ? [`*${heading}*\n${fields.join('  ·  ')}`] : [];
    });
    if (!groups.length) return [];
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: groups.join('\n\n') } }];
    const links = [[sonarUrl, 'SonarCloud'], [badgesUrl, 'CI Badges']].flatMap(([value, label]) => {
        if (!value) return [];
        try {
            const url = new URL(value);
            if (url.protocol === 'https:' && !url.username && !url.password) return [`<${escape(url.href.replaceAll('|', '%7C'))}|${label}>`];
        } catch { /* An invalid optional URL must not break notifications. */ }
        return [];
    });
    if (links.length) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: links.join('  ·  ') }] });
    return blocks;
}

/** Build a compact Slack attachment with details only for unsuccessful jobs. */
export function buildSlackMessage({ repository, branch, version, runNumber, runAttempt, url, status, results = [], release = false, badges, badgesUrl, sonarUrl }) {
    const { icon, color, label } = styles[status];
    const title = `${icon} *${release ? 'Release' : 'Build'} ${label}* · ${escape(repository)}`;
    const details = [
        `:herb: ${escape(branch)}`,
        version && `:package: ${escape(version)}`,
        `<${escape(url)}|Run #${escape(runNumber)}>`,
        runAttempt && `Attempt ${escape(runAttempt)}`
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

    if (!release) blocks.push(...buildBadgeBlocks(badges, badgesUrl, sonarUrl));

    return {
        text: `${release ? 'Release' : 'Build'} ${label} — ${repository} (${branch})`,
        attachments: [{ color, blocks }]
    };
}
