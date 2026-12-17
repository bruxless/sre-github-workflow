import { appendFileSync, readFileSync } from 'node:fs';

// Keep tool-controlled text out of GitHub workflow command syntax and Markdown.
// eslint-disable-next-line no-control-regex -- Strip control characters from external input.
export const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ');

export function annotation(level, message) {
    const escaped = String(message).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.log(`::${level}::${escaped}`);
}

/** Reporting is best effort; never change a build result because a summary is unavailable. */
export function summary(title, lines, file = process.env.GITHUB_STEP_SUMMARY) {
    if (!file) return;
    try {
        appendFileSync(file, `\n## ${title}\n\n${lines.map(line => `    ${clean(line)}`).join('\n')}\n\n`);
    } catch (error) {
        annotation('warning', `Unable to write ${title} summary: ${error.message}`);
    }
}

/** Keep sequential tool output grouped, but make the outcome visible outside the group. */
export function operation(label, execute) {
    const start = Date.now();
    console.log(`::group::${clean(label).replaceAll('%', '%25')}`);
    try {
        const result = execute();
        console.log('::endgroup::');
        console.log(`✅ ${clean(label)} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
        return result;
    } catch (error) {
        console.log('::endgroup::');
        annotation('error', `${label}: ${error.message}`);
        throw new Error(`${label}: ${error.message}`, { cause: error });
    }
}

/** Inspect existing lint reports without changing the configured failure threshold. */
export function lintLines(sarif, fallbackFile) {
    if (sarif.version !== '2.1.0' || !Array.isArray(sarif.runs)) throw new Error('Invalid SARIF report');
    return sarif.runs.flatMap(run => {
        if (!Array.isArray(run.results)) throw new Error('Missing SARIF results');
        return run.results.map(result => {
            const location = result.locations?.[0]?.physicalLocation;
            const rule = run.tool?.driver?.rules?.[result.ruleIndex];
            const file = fallbackFile || location?.artifactLocation?.uri || 'Unknown file';
            return `${result.level || rule?.defaultConfiguration?.level || 'note'} ${result.ruleId || rule?.id || 'Unknown rule'} — ${file}:${location?.region?.startLine ?? '?'} — ${clean(result.message?.text ?? result.message?.markdown)}`;
        });
    });
}

// Optional report summaries reuse the existing artifacts; no second lint or SBOM run.
export function reportLint(file) {
    const findings = lintLines(JSON.parse(readFileSync(file, 'utf8')));
    const errors = findings.filter(line => line.startsWith('error ')).length;
    const warnings = findings.filter(line => line.startsWith('warning ')).length;
    const lines = [`${errors} error(s), ${warnings} warning(s), ${findings.length - errors - warnings} other finding(s)`, ...findings.slice(0, 50)];
    if (findings.length > 50) lines.push(`See the SARIF artifact for the remaining ${findings.length - 50} finding(s).`);
    for (const line of lines) console.log(`  ${clean(line)}`);
    summary('ESLint findings', lines);
}
