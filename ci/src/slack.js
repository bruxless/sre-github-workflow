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
        const text = problems.map(([name, result]) => `${styles[result].icon} ${escape(name)}`).join('  ·  ');
        blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
    }

    return {
        text: `${release ? 'Release' : 'Build'} ${label} — ${repository} (${branch})`,
        attachments: [{ color, blocks }]
    };
}
