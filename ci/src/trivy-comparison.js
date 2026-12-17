import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { scanTarget, scanTargets } from './trivy.js';

const severityList = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const clean = value => String(value).replace(/[\x00-\x1f\x7f]/g, ' ');

function identity(name, version, purl) {
    // Normalize Maven qualifiers and subpaths: the same GAV can occur in many modules.
    if (typeof purl === 'string') {
        const match = purl.match(/^pkg:maven\/([^/]+)\/([^@]+)@([^?#]+)/);
        if (match) {
            try { return `${decodeURIComponent(match[1])}:${decodeURIComponent(match[2])}@${decodeURIComponent(match[3])}`; }
            catch { /* Fall back to the report's name/version. */ }
        }
        // Preserve OS qualifiers (architecture, distribution, epoch) for image comparisons.
        if (purl.startsWith('pkg:npm/')) return purl.split(/[?#]/)[0];
        if (purl.startsWith('pkg:')) return purl.split('#')[0];
    }
    if (!name || !version) throw new Error('Package identity missing in Trivy JSON');
    return `${name}@${version}`;
}

/** Compare unique reported coordinates, not repeated paths or module occurrences. */
export function readInventory(file) {
    const report = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(report.Results)) throw new Error('Missing Trivy JSON results');
    const packages = new Set();
    const findings = new Map();
    for (const result of report.Results) {
        const byId = new Map();
        const byCoordinate = new Map();
        for (const pkg of result.Packages || []) {
            const key = identity(pkg.Name, pkg.Version, pkg.Identifier?.PURL);
            packages.add(key);
            if (pkg.ID) byId.set(pkg.ID, key);
            const coordinate = identity(pkg.Name, pkg.Version);
            if (!byCoordinate.has(coordinate)) byCoordinate.set(coordinate, new Set());
            byCoordinate.get(coordinate).add(key);
        }
        for (const vuln of result.Vulnerabilities || []) {
            if (!vuln.VulnerabilityID) throw new Error('Missing vulnerability ID');
            const matches = byCoordinate.get(identity(vuln.PkgName, vuln.InstalledVersion));
            const coordinate = vuln.PkgIdentifier?.PURL
                ? identity(vuln.PkgName, vuln.InstalledVersion, vuln.PkgIdentifier.PURL)
                : byId.get(vuln.PkgID) ?? (matches?.size === 1 ? [...matches][0] : identity(vuln.PkgName, vuln.InstalledVersion));
            const key = `${vuln.VulnerabilityID} | ${coordinate}`;
            const severity = severityList.includes(vuln.Severity) ? vuln.Severity : 'UNKNOWN';
            const prior = findings.get(key);
            if (!prior || severityList.indexOf(severity) > severityList.indexOf(prior)) findings.set(key, severity);
        }
    }
    if (!packages.size) throw new Error('No package inventory in Trivy JSON — comparison unavailable');
    return { packages: [...packages].sort(), findings: Object.fromEntries([...findings].sort(([a],[b]) => a.localeCompare(b))) };
}

const difference = (left, right) => {
    const set = new Set(right);
    return left.filter(value => !set.has(value));
};

export function compareInventories(reference, candidate) {
    const a = Object.keys(reference.findings);
    const b = Object.keys(candidate.findings);
    return {
        packagesOnlyInReference: difference(reference.packages, candidate.packages),
        packagesOnlyInCandidate: difference(candidate.packages, reference.packages),
        findingsOnlyInReference: difference(a, b),
        findingsOnlyInCandidate: difference(b, a),
        severityDifferences: a.filter(key => candidate.findings[key] && candidate.findings[key] !== reference.findings[key])
            .map(key => ({ key, reference: reference.findings[key], candidate: candidate.findings[key] }))
    };
}

/** Compare scans without changing the original security policy or badge metrics. */
export function compareBuildScans(targets, file, {
    execute, summaryFile = process.env.GITHUB_STEP_SUMMARY,
    label = 'Maven', referenceOutcome
} = {}) {
    const results = [];
    for (const [index, target] of targets.entries()) {
        const start = performance.now();
        console.log(`\n=== Trivy comparison: ${label} / ${target.mode} ===`);
        let outcome;
        let generationSeconds;
        if (index === 0) {
            outcome = referenceOutcome ?? scanTargets(`${label} vulnerability scan (reference ${target.mode})`, [target], execute, summaryFile)[0];
        } else {
            // Optional SBOM generation is timed separately from the vulnerability scan.
            if (target.prepare) {
                try { target.prepare(); }
                catch (error) { outcome = { status: 'error', error: error.message }; }
                generationSeconds = Math.round((performance.now() - start) / 100) / 10;
            }
            if (!outcome) outcome = scanTarget(target, execute);
        }
        const total = outcome.seconds ?? Math.round((performance.now() - start) / 100) / 10;
        const row = { mode: target.mode, status: outcome.status, seconds: total };
        if (generationSeconds !== undefined) {
            row.generationSeconds = generationSeconds;
            row.scanSeconds = Math.round(Math.max(0, total - generationSeconds) * 10) / 10;
        }
        if (outcome.error) row.error = outcome.error;
        if (outcome.status !== 'error') {
            try {
                row.inventory = readInventory(target.jsonFile);
                row.packages = row.inventory.packages.length;
                row.findings = Object.keys(row.inventory.findings).length;
                row.severities = Object.fromEntries(severityList.map(severity => [severity, Object.values(row.inventory.findings).filter(s => s === severity).length]));
            } catch (error) {
                row.inventoryError = error.message;
            }
        }
        results.push(row);
        console.log(`${row.mode}: ${row.status}, ${row.seconds}s, packages=${row.packages ?? 'N/A'}, vulnerabilities=${row.findings ?? 'N/A'}${row.error ? ' — ' + row.error : ''}`);
    }

    const reference = results[0];
    const comparisons = Object.fromEntries(results.slice(1).map(row => [row.mode,
        reference.inventory && row.inventory ? compareInventories(reference.inventory, row.inventory) : null]));
    const complete = results.every(row => row.inventory && row.status !== 'error');
    const lines = [
        `## Trivy comparison (${label})`,
        '',
        '| Mode | Status | Total (s) | SBOM generation (s) | Unique packages | Unique findings | UNKNOWN | LOW | MEDIUM | HIGH | CRITICAL |',
        '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
        ...results.map(row => `| ${row.mode} | ${row.status} | ${row.seconds} | ${row.generationSeconds ?? '—'} | ${row.packages ?? 'N/A'} | ${row.findings ?? 'N/A'} | ${row.severities?.UNKNOWN ?? 'N/A'} | ${row.severities?.LOW ?? 'N/A'} | ${row.severities?.MEDIUM ?? 'N/A'} | ${row.severities?.HIGH ?? 'N/A'} | ${row.severities?.CRITICAL ?? 'N/A'} |`),
        '',
        `| Compared to ${reference.mode} | Packages missing | Extra packages | Findings missing | Extra findings | Severity differences |`,
        '| --- | ---: | ---: | ---: | ---: | ---: |',
        ...Object.entries(comparisons).map(([mode, diff]) => `| ${mode} | ${diff?.packagesOnlyInReference.length ?? 'N/A'} | ${diff?.packagesOnlyInCandidate.length ?? 'N/A'} | ${diff?.findingsOnlyInReference.length ?? 'N/A'} | ${diff?.findingsOnlyInCandidate.length ?? 'N/A'} | ${diff?.severityDifferences.length ?? 'N/A'} |`),
        '',
        complete ? 'All inventories available. Review package and finding differences in the comparison artifact (matching counts alone do not prove equivalence).' : '⚠️ Comparison incomplete: at least one scan or package inventory is unavailable.',
        'Reference scan controls the existing quality policy and badge/metrics. Other scans are experimental; their errors and blocking findings are reported above.',
        ...results.flatMap(row => (row.error || row.inventoryError) ? [`    ${row.mode}: ${clean(row.error || row.inventoryError)}`] : [])
    ];
    writeFileSync(file, JSON.stringify({ complete, reference: reference.mode, results, comparisons }, null, 2) + '\n');
    console.log(lines.join('\n'));
    if (summaryFile) appendFileSync(summaryFile, lines.join('\n') + '\n\n');
    return { complete, results, comparisons };
}
