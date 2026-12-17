import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readInventory } from '../../ci/src/trivy-comparison.js';

const dirs = [];
const runtime = fileURLToPath(new URL('../../ci/src/runtime.js', import.meta.url));
const version = '1.2.3';
const policy = { enabled: true, severity: 'HIGH,CRITICAL', timeout: '7m', ignore_unfixed: true, fail_on_vulnerability: true };
const images = ['app', 'db'].map(name => ({ name, namespace: 'bruxless', publish: true }));
const bom = { bomFormat: 'CycloneDX', specVersion: '1.6', metadata: { component: { version } },
    components: [{ name: 'example', version: '1' }], dependencies: [] };

afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'trivy-extra-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'target'));
    mkdirSync(join(dir, 'ci-transfer/docker'), { recursive: true });
    writeFileSync(join(dir, 'target/bom.json'), JSON.stringify(bom));
    writeFileSync(join(dir, '.trivyignore'), 'CVE-example\n');
    writeFileSync(join(dir, 'ci-transfer/docker/trivyignore.txt'), 'CVE-example\n');
    const command = join(dir, 'trivy');
    writeFileSync(command, `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_ARGS, JSON.stringify(a)+'\\n');
const format = a[a.indexOf('--format')+1];
if (format === 'cyclonedx' && a.at(-1) === process.env.FAIL_GENERATION) process.exit(1);
if (format === 'json' && a.at(-1) === process.env.FAIL_REFERENCE) process.exit(1);
const result = format === 'sarif' ? {version:'2.1.0',runs:[{results:[]}]}
    : format === 'cyclonedx' ? ${JSON.stringify(bom)}
    : {Results:[{Packages:[{Name:'example',Version:'1'}], Vulnerabilities:[]}]};
fs.writeFileSync(a[a.indexOf('--output')+1],JSON.stringify(result));
`);
    chmodSync(command, 0o755);
    const docker = join(dir, 'docker');
    writeFileSync(docker, '#!/bin/sh\nprintf "sha256:example\\n"\n');
    chmodSync(docker, 0o755);
    const out = join(dir, 'outputs');
    const argsFile = join(dir, 'calls');
    const env = {
        ...process.env, RUNNER_TEMP: dir, PROJECT_VERSION: version, GITHUB_WORKSPACE: dir,
        CI_CONFIG: JSON.stringify({ security: { trivy: { build: policy, docker: policy }, sbom: { build: { enabled: true }, docker: { enabled: true } } }, docker: { images } }),
        CI_BADGE_METRICS: 'true', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir,'summary'),
        TEST_ARGS: argsFile, PATH: dir + ':' + process.env.PATH
    };
    return {
        dir, run(task, extra = {}) {
            rmSync(argsFile, {force:true});
            rmSync(out, {force:true});
            return spawnSync(process.execPath, [runtime,task], { cwd: dir, env: {...env,...extra}, encoding:'utf8' });
        },
        calls: () => readFileSync(argsFile,'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(a => a[0] !== 'convert'),
        metrics: () => readFileSync(out,'utf8').trim().split('\n').map(line => JSON.parse(line.slice('scan_metrics='.length))),
        comparison: file => JSON.parse(readFileSync(join(dir,file),'utf8'))
    };
}

it('compares npm filesystem with the existing CycloneDX output and identical policy', () => {
    const f = fixture();
    const result = f.run('compare-npm-scans');
    expect(result.status,result.stderr).toBe(0);
    const calls = f.calls();
    expect(calls.map(a => a[0])).toEqual(['fs','sbom']);
    expect(calls[0]).toContain('node_modules');
    expect(calls[1].at(-1)).toBe(join(f.dir,'target/bom.json'));
    expect(f.metrics()).toHaveLength(1);
    expect(f.comparison('ci-reports/trivy-comparison.json').complete).toBe(true);
    rmSync(join(f.dir,'target/bom.json'));
    expect(f.run('compare-npm-scans').status).toBe(0);
    expect(f.calls().map(a => a[0])).toEqual(['fs']);
    expect(f.comparison('ci-reports/trivy-comparison.json').complete).toBe(false);
});

it('compares each Docker image with a Trivy-generated SBOM and aggregates only the reference metrics', () => {
    const f = fixture();
    writeFileSync(join(f.dir,'syft-placeholder'), 'unused');
    const result = f.run('compare-docker-scans');
    expect(result.status,result.stderr).toBe(0);
    const calls = f.calls();
    expect(calls.map(a=>a[0])).toEqual(['image','image','image','sbom','image','sbom']);
    for (const a of calls) expect(a[a.indexOf('--pkg-types')+1]).toBe('os,library');
    for (const a of calls.filter(a => a[a.indexOf('--format')+1] !== 'cyclonedx')) {
        expect(a[a.indexOf('--ignorefile')+1]).toBe(join(f.dir,'ci-transfer/docker/trivyignore.txt'));
        expect(a).toContain('--ignore-unfixed');
    }
    expect(f.metrics()).toMatchObject([{ targets:2, errors:0 }]);
    for (const image of images) {
        const comparison = f.comparison(`trivy-docker-comparison/${image.name}-comparison.json`);
        expect(comparison.complete).toBe(true);
        expect(comparison.results[1].generationSeconds).toBeTypeOf('number');
    }

    // Failed experimental generation does not affect baseline metrics or next image.
    expect(f.run('compare-docker-scans', {FAIL_GENERATION:'bruxless/app:1.2.3'}).status).toBe(0);
    expect(f.metrics()).toMatchObject([{targets:2,errors:0}]);
    expect(f.comparison('trivy-docker-comparison/app-comparison.json').results[1].status).toBe('error');
    expect(f.comparison('trivy-docker-comparison/db-comparison.json').complete).toBe(true);

    // Baseline error still blocks, but all candidate scans are attempted.
    expect(f.run('compare-docker-scans', {FAIL_REFERENCE:'bruxless/app:1.2.3'}).status).toBe(1);
    expect(f.metrics()).toMatchObject([{targets:2,errors:1}]);
    expect(f.comparison('trivy-docker-comparison/app-comparison.json').results[1].status).toBe('passed');
});

it('keeps distribution and architecture in OS identities and resolves vulnerability package IDs', () => {
    const f = fixture();
    const file = join(f.dir,'inventory.json');
    const purl = 'pkg:rpm/redhat/example@1?arch=x86_64&distro=rhel-10';
    writeFileSync(file, JSON.stringify({Results:[{
        Packages:[{ID:'p1',Name:'example',Version:'1',Identifier:{PURL:purl}}],
        Vulnerabilities:[{VulnerabilityID:'CVE-example',PkgID:'p1',PkgName:'example',InstalledVersion:'1',Severity:'HIGH'}]
    }]}));
    expect(readInventory(file)).toEqual({packages:[purl],findings:{['CVE-example | '+purl]:'HIGH'}});
});
