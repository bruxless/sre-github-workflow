import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateMavenSbom } from '../../ci/src/maven-sbom.js';

const dirs = [];
const runtime = fileURLToPath(new URL('../../ci/src/runtime.js', import.meta.url));
const version = '1.2.3-SNAPSHOT-123-1';
const bom = () => ({
    bomFormat: 'CycloneDX', specVersion: '1.6',
    metadata: { component: { name: 'project', version } },
    components: [{ type: 'library', name: 'library', version: '2.0', purl: 'pkg:maven/example/library@2.0?type=jar' }],
    dependencies: [{ ref: 'root', dependsOn: ['library'] }]
});
function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'ci-maven-sbom-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'build'));
    const file = join(dir, 'build/maven-bom.json');
    writeFileSync(file, JSON.stringify(bom()));
    return { dir, file };
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Maven CycloneDX input', () => {
    it('requires a valid, versioned Maven SBOM with dependency graph', () => {
        const { file } = fixture();
        expect(validateMavenSbom(file, version)).toBe(1);
        expect(() => validateMavenSbom(file, 'older')).toThrow('does not match');
        for (const mutate of [
            value => { value.bomFormat = 'SPDX'; },
            value => { value.components = []; },
            value => { delete value.dependencies; },
            value => { delete value.components[0].purl; },
            value => { value.components.push({ type: 'library', version: '1' }); }
        ]) {
            const value = bom();
            mutate(value);
            writeFileSync(file, JSON.stringify(value));
            expect(() => validateMavenSbom(file, version)).toThrow();
        }
        writeFileSync(file, 'not json');
        expect(() => validateMavenSbom(file, version)).toThrow('Cannot read');
        rmSync(file);
        expect(() => validateMavenSbom(file, version)).toThrow('Cannot read');
    });

    it('compares the transferred SBOM and both filesystem scans without a mode setting', () => {
        const { dir, file } = fixture();
        const command = join(dir, 'trivy');
        writeFileSync(command, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_ARGS, JSON.stringify(args) + '\\n');
const report = args[0] === 'convert' || args[args.indexOf('--format')+1] === 'sarif'
    ? {version:'2.1.0', runs:[{results:[]}]}
    : {Results:[{Packages:[{Name:'example:library',Version:'2.0'}], Vulnerabilities:[]}]};
fs.writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify(report));
`);
        chmodSync(command, 0o755);
        const output = join(dir, 'outputs');
        const argsFile = join(dir, 'args.jsonl');
        writeFileSync(join(dir, '.trivyignore'), 'CVE-example\n');
        const policy = { enabled: true, severity: 'HIGH,CRITICAL', timeout: '7m', ignore_unfixed: true, fail_on_vulnerability: true };
        const env = {
            ...process.env, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, PROJECT_VERSION: version,
            CI_CONFIG: JSON.stringify({ builder: 'maven', security: { trivy: { build: policy } } }),
            GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, 'summary'), CI_BADGE_METRICS: 'true',
            PATH: dir + ':' + process.env.PATH, TEST_ARGS: argsFile
        };
        const execute = (task = 'compare-maven-scans') => {
            rmSync(argsFile, {force:true});
            return spawnSync(process.execPath, [runtime, task], { cwd: dir, env, encoding: 'utf8' });
        };
        const scans = () => readFileSync(argsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(args => args[0] !== 'convert');
        const result = execute();
        expect(result.status, result.stderr).toBe(0);
        const args = scans();
        expect(args.map(a => a[0])).toEqual(['fs','sbom','fs']);
        expect(args[1].at(-1)).toBe(file);
        expect(args[2]).toContain('--offline-scan');
        expect(args[0]).not.toContain('--offline-scan');
        for (const scan of args) {
            expect(scan).toContain('--ignore-unfixed');
            expect(scan[scan.indexOf('--severity')+1]).toBe('HIGH,CRITICAL');
            expect(scan[scan.indexOf('--ignorefile')+1]).toBe(join(dir, '.trivyignore'));
        }
        expect(readFileSync(output, 'utf8')).toContain('"errors":0');
        const comparison = () => JSON.parse(readFileSync(join(dir,'ci-reports/trivy-comparison.json'),'utf8'));
        expect(comparison().complete).toBe(true);

        // A missing SBOM is reported, without preventing either filesystem scan.
        rmSync(file);
        expect(execute().status).toBe(0);
        expect(scans().map(a => a[0])).toEqual(['fs','fs']);
        expect(comparison().complete).toBe(false);
        expect(comparison().results[1].status).toBe('error');

        // The original filesystem command remains available during the experiment.
        expect(execute('build-scan').status).toBe(0);
        expect(scans()).toHaveLength(1);
        expect(scans()[0][0]).toBe('fs');
        expect(scans()[0]).not.toContain('--offline-scan');
    });
});
