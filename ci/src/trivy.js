import { annotation } from './reporting.js';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';

// Keep policy findings distinct from Trivy's normal execution error (exit 1).
const FINDINGS_EXIT_CODE = 10;
const severities = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ');

/** Read findings from the same SARIF report retained as a CI artifact. */
export function readFindings(file) {
    const sarif = JSON.parse(readFileSync(file, 'utf8'));
    if (sarif.version !== '2.1.0' || !Array.isArray(sarif.runs) || !sarif.runs.length) {
        throw new Error('Invalid SARIF report');
    }
    return sarif.runs.flatMap(run => {
        if (!Array.isArray(run.results)) throw new Error('Missing SARIF results');
        const rules = run.tool?.driver?.rules ?? [];
        return run.results.map(result => {
            const rule = rules.find(rule => rule.id === result.ruleId) ?? rules[result.ruleIndex];
            const message = result.message?.text ?? '';
            const field = name => message.match(new RegExp(`^${name}:\\s*([^\\r\\n]*)`, 'm'))?.[1]?.trim();
            const severity = field('Severity') ?? rule?.properties?.tags?.find(tag => severities.includes(tag));
            return {
                id: clean(result.ruleId ?? rule?.id ?? 'Unknown rule'),
                severity: severities.includes(severity) ? severity : 'UNKNOWN',
                package: clean(field('Package')),
                installed: clean(field('Installed Version')),
                fixed: clean(field('Fixed Version')),
                location: clean(result.locations?.[0]?.physicalLocation?.artifactLocation?.uri),
                description: clean(rule?.shortDescription?.text ?? message)
            };
        });
    });
}

/** Scan once, retain the original SARIF, and classify the native exit status. */
export function scanTarget({ target, file, args, blocking, validate, jsonFile, ignoreFile = resolve(process.env.GITHUB_WORKSPACE || process.cwd(), '.trivyignore') }, execute = spawnSync) {
    const outcome = { target, file, findings: [], status: 'error' };
    try {
        rmSync(file, { force: true });
        if (jsonFile) rmSync(jsonFile, { force: true });
        validate?.();
        const ignoreArgs = existsSync(ignoreFile) ? ['--ignorefile', ignoreFile] : [];
        console.log(ignoreArgs.length ? `Trivy ignore file: ${ignoreFile} (found)` : 'Trivy ignore file: not found — no project-specific exclusions applied');
        const command = [...args.slice(0, -1), ...ignoreArgs, '--exit-code', blocking ? String(FINDINGS_EXIT_CODE) : '0', '--format', jsonFile ? 'json' : 'sarif', ...(jsonFile ? ['--list-all-pkgs'] : []), '--output', jsonFile || file, args.at(-1)];
        console.log(`> trivy ${command.join(' ')}`);
        const result = execute('trivy', command, { stdio: 'inherit' });
        if (result.error || result.signal || ![0, FINDINGS_EXIT_CODE].includes(result.status)) {
            throw new Error(result.error?.message ?? (result.signal ? `Terminated by ${result.signal}` : `Trivy exited with status ${result.status}`));
        }
        if (jsonFile) {
            // Conversion does not execute another scan. Preserve already-filtered findings.
            const converted = execute('trivy', ['convert', '--format', 'sarif', '--ignorefile', '', '--severity', severities.join(','), '--output', file, jsonFile], { stdio: 'inherit' });
            if (converted.status !== 0 || converted.error || converted.signal) throw new Error('Trivy JSON to SARIF conversion failed');
        }
        outcome.findings = readFindings(file);
        if (result.status === FINDINGS_EXIT_CODE && (!blocking || !outcome.findings.length)) {
            throw new Error('Trivy returned a findings exit code without matching report findings or policy');
        }
        if (blocking && outcome.findings.length && result.status === 0) {
            throw new Error('Trivy returned success despite blocking report findings');
        }
        outcome.status = result.status === FINDINGS_EXIT_CODE ? 'blocked' : outcome.findings.length ? 'warning' : 'passed';
    } catch (error) {
        outcome.error = clean(error.message);
    }
    return outcome;
}

function describe(outcome) {
    const labels = { passed: '✅ Passed — no matching findings', warning: '⚠️ Findings detected (non-blocking)', blocked: '❌ Blocking findings detected', error: '❌ Scanner/report execution error' };
    const lines = [`${labels[outcome.status]}: ${clean(outcome.target)}`];
    if (outcome.error) lines.push(`  Error: ${outcome.error}`);
    for (const finding of outcome.findings) {
        lines.push(`  ${finding.severity} ${finding.id}`);
        if (finding.package) lines.push(`    Package: ${finding.package}`);
        if (finding.installed) lines.push(`    Installed version: ${finding.installed}`);
        if (finding.package) lines.push(`    Fixed version (reported): ${finding.fixed || 'Not reported'}`);
        if (finding.location) lines.push(`    Location: ${finding.location}`);
        if (finding.description) lines.push(`    ${finding.description}`);
    }
    lines.push(`  Report: ${basename(outcome.file)}`);
    return lines.join('\n');
}

/** Report every target before failing the step. No policy changes or repeat scans. */
export function scanTargets(title, targets, execute = spawnSync, summaryFile = process.env.GITHUB_STEP_SUMMARY) {
    const outcomes = [];
    for (const target of targets) {
        console.log(`\nScanning: ${clean(target.target)}`);
        const start = performance.now();
        const outcome = scanTarget(target, execute);
        outcome.seconds = Math.round((performance.now() - start) / 100) / 10;
        outcomes.push(outcome);
        console.log(describe(outcome));
    }
    const counts = Object.fromEntries(severities.map(severity => [severity, 0]));
    for (const outcome of outcomes) for (const finding of outcome.findings) counts[finding.severity]++;
    const blocked = outcomes.filter(outcome => outcome.status === 'blocked');
    const errors = outcomes.filter(outcome => outcome.status === 'error');
    const warnings = outcomes.filter(outcome => outcome.status === 'warning');
    const passed = outcomes.filter(outcome => outcome.status === 'passed');
    const summary = [
        `${title}: ${outcomes.length} target(s), ${passed.length} passed, ${warnings.length} with non-blocking findings, ${blocked.length} blocked, ${errors.length} execution error(s)`,
        `Findings: ${severities.map(severity => `${severity}=${counts[severity]}`).join(', ')}`,
        ...blocked.map(outcome => `Blocked: ${clean(outcome.target)} (${outcome.findings.length} finding(s))`),
        ...errors.map(outcome => `Execution error: ${clean(outcome.target)} — ${outcome.error}`),
        blocked.length || errors.length ? '❌ Security check failed. Artifact publication is blocked.' : '✅ Security check completed.'
    ].join('\n');
    console.log(`\n${summary}`);
    if (summaryFile) {
        // Indented Markdown code blocks keep scanner-controlled content as plain text.
        const body = [summary, ...outcomes.map(describe)].join('\n\n');
        try {
            appendFileSync(summaryFile, `\n## ${title}\n\n${body.split('\n').map(line => `    ${line}`).join('\n')}\n\n`);
        } catch (error) {
            console.warn(`Unable to write scan summary: ${clean(error.message)}`);
        }
    }
    for (const outcome of blocked) annotation('error', `${title}: ${outcome.target} — ${outcome.findings.length} blocking finding(s); ${basename(outcome.file)}`);
    for (const outcome of errors) annotation('error', `${title}: ${outcome.target} — ${outcome.error}`);
    if (blocked.length || errors.length) {
        console.error(`${title} failed: ${blocked.length} target(s) with blocking findings; ${errors.length} scanner/report error(s). See the details above and the SARIF artifacts.`);
        process.exitCode = 1;
    }
    if (process.env.GITHUB_OUTPUT && process.env.CI_BADGE_METRICS === 'true') {
        try {
            appendFileSync(process.env.GITHUB_OUTPUT, `scan_metrics=${JSON.stringify({
                counts, targets: outcomes.length, blocked: blocked.length, errors: errors.length
            })}\n`);
        } catch (error) {
            console.warn(`Unable to write badge metrics: ${clean(error.message)}`);
        }
    }
    return outcomes;
}
