import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateNpmSbom } from '../../ci/src/sbom.js';

const dirs = [];
const runtime = fileURLToPath(new URL('../../ci/src/runtime.js', import.meta.url));
const version = '1.2.3';
const policy = { enabled: true, severity: 'HIGH,CRITICAL', timeout: '7m', ignore_unfixed: true, fail_on_vulnerability: true };
const images = ['app', 'db'].map(name => ({ name, namespace: 'bruxless', publish: true }));
const bom = { bomFormat: 'CycloneDX', specVersion: '1.6', metadata: { component: { version } },
    components: [{ type: 'library', name: 'example', version: '1', purl: 'pkg:npm/example@1' }], dependencies: [] };

afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function fixture({ blocking = true, archive = true, enabled = true } = {}) {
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
if (a[0] === 'sbom' && a.at(-1).endsWith(process.env.FAIL_SCAN || '/never-match')) process.exit(1);
const found = a[0] === 'sbom' && a.at(-1).endsWith(process.env.FINDING || '/never-match');
const result = format === 'sarif' ? {version:'2.1.0',runs:[{results:found ? [{ruleId:'CVE-example',message:{text:'Severity: HIGH'}}] : []}]}
    : format === 'cyclonedx' ? ${JSON.stringify(bom)}
    : {Results:[{Packages:[{Name:'example',Version:'1'}], Vulnerabilities:[]}]};
fs.writeFileSync(a[a.indexOf('--output')+1],JSON.stringify(result));
if (found) process.exit(Number(a[a.indexOf('--exit-code')+1]));
`);
    chmodSync(command, 0o755);
    const docker = join(dir, 'docker');
    writeFileSync(docker, '#!/bin/sh\nprintf "sha256:example\\n"\n');
    chmodSync(docker, 0o755);
    const out = join(dir, 'outputs');
    const argsFile = join(dir, 'calls');
    const env = {
        ...process.env, RUNNER_TEMP: dir, PROJECT_VERSION: version, GITHUB_WORKSPACE: dir,
        CI_CONFIG: JSON.stringify({ builder: 'npm', security: { trivy: { build: {...policy, enabled, fail_on_vulnerability: blocking}, docker: {...policy, enabled, fail_on_vulnerability: blocking} }, sbom: { build: { enabled: archive }, docker: { enabled: archive } } }, docker: { images } }),
        CI_BADGE_METRICS: 'true', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir,'summary'),
        TEST_ARGS: argsFile, PATH: dir + ':' + process.env.PATH
    };
    return {
        dir, run(task, extra = {}) {
            rmSync(argsFile, {force:true});
            rmSync(out, {force:true});
            return spawnSync(process.execPath, [runtime,task], { cwd: dir, env: {...env,...extra}, encoding:'utf8' });
        },
        calls: () => { try { return readFileSync(argsFile,'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } },
        metrics: () => readFileSync(out,'utf8').trim().split('\n').map(line => JSON.parse(line.slice('scan_metrics='.length))),
        comparison: file => JSON.parse(readFileSync(join(dir,file),'utf8'))
    };
}

it('scans only the flat npm SBOM and preserves scan policy and metrics', () => {
    const f = fixture();
    const result = f.run('build-scan');
    expect(result.status,result.stderr).toBe(0);
    const calls = f.calls();
    expect(calls.map(a => a[0])).toEqual(['sbom']);
    expect(calls[0].at(-1)).toBe(join(f.dir,'target/bom.json'));
    expect(calls[0][calls[0].indexOf('--pkg-types')+1]).toBe('library');
    expect(f.metrics()).toMatchObject([{ targets:1, errors:0 }]);

    expect(f.run('build-scan', {FINDING:'bom.json'}).status).toBe(1);
    expect(f.metrics()).toMatchObject([{ targets:1, blocked:1, counts:{HIGH:1} }]);

    rmSync(join(f.dir,'target/bom.json'));
    expect(f.run('build-scan').status).toBe(1);
    expect(f.calls()).toEqual([]);
    expect(f.metrics()).toMatchObject([{ targets:1, errors:1 }]);
});

it('rejects npm nested, stale or invalid inventories', () => {
    const f = fixture();
    const file = join(f.dir,'target/bom.json');
    expect(validateNpmSbom(file, version)).toBe(1);
    expect(() => validateNpmSbom(file, 'older')).toThrow('does not match');
    const nested = structuredClone(bom);
    nested.components[0].components = [structuredClone(bom.components[0])];
    writeFileSync(file, JSON.stringify(nested));
    expect(f.run('build-scan').status).toBe(1);
    expect(f.calls()).toEqual([]);
    expect(f.metrics()).toMatchObject([{ errors:1 }]);
});

it('generates one Trivy SBOM per image and scans exactly those verified files', () => {
    const f = fixture();
    expect(f.run('docker-sbom').status).toBe(0);
    expect(f.calls().map(a=>a[0])).toEqual(['image','image']);
    expect(f.calls().every(a => a.includes('cyclonedx') && !a.includes('vuln'))).toBe(true);
    const result = f.run('docker-scan');
    expect(result.status,result.stderr).toBe(0);
    const calls = f.calls();
    expect(calls.map(a=>a[0])).toEqual(['sbom','sbom']);
    for (const a of calls) {
        expect(a[a.indexOf('--pkg-types')+1]).toBe('os,library');
        expect(a[a.indexOf('--ignorefile')+1]).toBe(join(f.dir,'ci-transfer/docker/trivyignore.txt'));
        expect(a).toContain('--ignore-unfixed');
    }
    expect(f.metrics()).toMatchObject([{ targets:2, errors:0 }]);
    expect(f.run('docker-scan', {FINDING:'docker-sbom-app.json'}).status).toBe(1);
    expect(f.calls()).toHaveLength(2);
    expect(f.metrics()).toMatchObject([{ targets:2, blocked:1, errors:0 }]);

    writeFileSync(join(f.dir,'ci-reports/docker-sbom-app.json'), JSON.stringify({...bom, extra:true}));
    expect(f.run('docker-scan').status).toBe(1);
    expect(f.calls().map(a=>a.at(-1))).toEqual([join(f.dir,'ci-reports/docker-sbom-db.json')]);
    expect(f.metrics()).toMatchObject([{targets:2,errors:1}]);
});

it('reports failed SBOM generation and still scans other images without fallback', () => {
    const f = fixture();
    expect(f.run('docker-sbom', {FAIL_GENERATION:'bruxless/app:1.2.3'}).status).toBe(1);
    expect(f.calls()).toHaveLength(2);
    expect(f.run('docker-scan').status).toBe(1);
    expect(f.calls().map(a=>a.at(-1))).toEqual([join(f.dir,'ci-reports/docker-sbom-db.json')]);
    expect(f.metrics()).toMatchObject([{targets:2,errors:1}]);
});

it('treats a scanner execution error as blocking independently of findings', () => {
    const f = fixture();
    expect(f.run('docker-sbom').status).toBe(0);
    expect(f.run('docker-scan', {FAIL_SCAN:'docker-sbom-app.json'}).status).toBe(1);
    expect(f.calls()).toHaveLength(2);
    expect(f.metrics()).toMatchObject([{targets:2,errors:1,blocked:0}]);
});

it('retains non-blocking findings when policy is informational', () => {
    const f = fixture({ blocking:false, archive:false });
    expect(f.run('build-scan', {FINDING:'bom.json'}).status).toBe(0);
    expect(f.metrics()).toMatchObject([{targets:1,blocked:0,errors:0,counts:{HIGH:1}}]);
    expect(f.run('docker-sbom').status).toBe(0);
    expect(f.run('docker-scan', {FINDING:'docker-sbom-app.json'}).status).toBe(0);
    expect(f.metrics()).toMatchObject([{targets:2,blocked:0,errors:0,counts:{HIGH:1}}]);
});

it('does not execute vulnerability scans when disabled', () => {
    const f = fixture({ enabled:false });
    expect(f.run('build-scan').status).toBe(0);
    expect(f.calls()).toEqual([]);
    expect(f.run('docker-scan').status).toBe(0);
    expect(f.calls()).toEqual([]);
    expect(f.run('docker-sbom').status).toBe(0);
    expect(f.calls().map(a=>a[0])).toEqual(['image','image']);
});
