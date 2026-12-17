import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareBuildScans } from '../../ci/src/trivy-comparison.js';

const dirs = [];
const savedExitCode = process.exitCode;
afterEach(() => {
    dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
    process.exitCode = savedExitCode;
});

function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'trivy-compare-'));
    dirs.push(dir);
    const targets = ['fs','sbom','offline'].map(mode => ({
        mode, target: mode, args: [mode === 'sbom' ? 'sbom' : 'fs', ...(mode === 'offline' ? ['--offline-scan'] : []), mode],
        file: join(dir, mode + '.sarif'), jsonFile: join(dir, mode + '.json'), blocking: false
    }));
    return { dir, targets };
}
const pkg = (name, qualifier = '') => ({ Name: 'group:' + name, Version: '1', Identifier: { PURL: `pkg:maven/group/${name}@1${qualifier}` } });
const vuln = (name, severity = 'HIGH') => ({ VulnerabilityID: 'CVE-example', PkgName: 'group:' + name, InstalledVersion: '1', Severity: severity });

function fakeScanner(calls, fail = null) {
    return (command, args) => {
        expect(command).toBe('trivy');
        calls.push(args);
        const output = args[args.indexOf('--output') + 1];
        if (args[0] === 'convert') {
            writeFileSync(output, JSON.stringify({ version: '2.1.0', runs: [{ results: [] }] }));
            return { status: 0 };
        }
        expect(args).toContain('--list-all-pkgs');
        const mode = args.at(-1);
        if (mode === fail) return { status: 1 };
        const reports = {
            fs: { Packages: [pkg('a'), pkg('a', '?type=jar'), pkg('b')], Vulnerabilities: [vuln('a'), vuln('a')] },
            sbom: { Packages: [pkg('a'), pkg('c')], Vulnerabilities: [vuln('a', 'CRITICAL'), vuln('c')] },
            offline: { Packages: [pkg('a')], Vulnerabilities: [] }
        };
        writeFileSync(output, JSON.stringify({ Results: [reports[mode]] }));
        return { status: 0 };
    };
}

it('compares all three scans by unique coordinates and CVE, not only totals', () => {
    const {dir, targets} = fixture();
    const calls = [];
    const file = join(dir, 'comparison.json');
    const summaryFile = join(dir, 'summary');
    const result = compareBuildScans(targets, file, { execute: fakeScanner(calls), summaryFile });
    expect(calls.filter(args => args[0] !== 'convert')).toHaveLength(3);
    expect(calls.filter(args => args[0] === 'convert')).toHaveLength(3);
    expect(result.complete).toBe(true);
    expect(result.results.map(row => row.packages)).toEqual([2, 2, 1]);
    expect(result.comparisons.sbom.packagesOnlyInReference).toEqual(['group:b@1']);
    expect(result.comparisons.sbom.packagesOnlyInCandidate).toEqual(['group:c@1']);
    expect(result.comparisons.sbom.findingsOnlyInCandidate).toEqual(['CVE-example | group:c@1']);
    expect(result.comparisons.sbom.severityDifferences).toHaveLength(1);
    expect(result.comparisons.offline.findingsOnlyInReference).toEqual(['CVE-example | group:a@1']);
    expect(JSON.parse(readFileSync(file, 'utf8')).complete).toBe(true);
    expect(readFileSync(summaryFile,'utf8')).toContain('Trivy comparison');
});

it('continues comparisons even if the authoritative scan errors', () => {
    const {dir, targets} = fixture();
    const calls = [];
    const result = compareBuildScans(targets, join(dir, 'comparison.json'), { execute: fakeScanner(calls, 'fs'), summaryFile: join(dir, 'summary') });
    expect(calls.filter(args => args[0] !== 'convert')).toHaveLength(3);
    expect(process.exitCode).toBe(1);
    expect(result.complete).toBe(false);
    expect(result.comparisons.sbom).toBeNull();
});

it('shows experimental scan errors without changing the existing publication policy', () => {
    const {dir, targets} = fixture();
    const calls = [];
    const result = compareBuildScans(targets, join(dir,'comparison.json'), { execute: fakeScanner(calls, 'sbom'), summaryFile: join(dir, 'summary') });
    expect(result.complete).toBe(false);
    expect(result.results[1].status).toBe('error');
    expect(result.results[2].status).toBe('passed');
    expect(process.exitCode).toBe(savedExitCode);
});
