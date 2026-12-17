import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { merge, normalize, branchRules, collectMetricsEnabled, evidenceEnabled, influxdbEnabled, resolveConfigFile } from '../../ci/src/config.js';
describe('Configuration', () => {
    it('merges nested overrides and replaces arrays', () => {
        expect(merge({ a: { x: 1, y: true }, b: [1, 2] }, { a: { y: false }, b: [] })).toEqual({ a: { x: 1, y: false }, b: [] });
    });
    it('preserves image order and explicit false values', () => {
        const config = normalize({ docker: { defaults: { publish: true }, images: [{ name: 'base', publish: false }, { name: 'app' }] }, helm: { defaults: {}, charts: [] } });
        expect(config.docker.images).toEqual([{ name: 'base', publish: false }, { name: 'app', publish: true }]);
    });
    it('rejects duplicate names', () => {
        expect(() => normalize({ docker: { defaults: {}, images: [{ name: 'x' }, { name: 'x' }] }, helm: { defaults: {}, charts: [] } })).toThrow();
    });
    it('selects evidence by exact branch name without changing publication rules', () => {
        const config = { release: { evidence: { enabled: true, branches: ['main'] } } };
        expect(evidenceEnabled(config, 'main', 'branch')).toBe(true);
        for (const branch of ['MAIN', 'main/test', 'develop', 'release', 'release/1.0']) {
            expect(evidenceEnabled(config, branch, 'branch')).toBe(false);
        }
        expect(evidenceEnabled(config, 'main', 'tag')).toBe(false);
        config.release.evidence.branches.push('develop', 'feature/test');
        expect(evidenceEnabled(config, 'develop', 'branch')).toBe(true);
        expect(evidenceEnabled(config, 'feature/test', 'branch')).toBe(true);
        expect(branchRules('feature/test').publish).toBe(false);
        config.release.evidence.enabled = false;
        expect(evidenceEnabled(config, 'main', 'branch')).toBe(false);
    });
    it('collects metrics when any reporting consumer is enabled, independently of publication', () => {
        const config = {
            badges: { enabled: false },
            release: { evidence: { enabled: false, branches: ['main'] } },
            metrics: { influxdb: { enabled: false, branches: ['develop', 'feature/test'] } }
        };
        expect(collectMetricsEnabled(config, 'main', 'branch')).toBe(false);
        config.badges.enabled = true;
        expect(collectMetricsEnabled(config, 'dependabot/test', 'branch')).toBe(true);
        expect(collectMetricsEnabled(config, 'v2.0.0', 'tag')).toBe(true);
        config.badges.enabled = false;
        config.release.evidence.enabled = true;
        expect(collectMetricsEnabled(config, 'main', 'branch')).toBe(true);
        expect(collectMetricsEnabled(config, 'main', 'tag')).toBe(false);
        expect(collectMetricsEnabled(config, 'main/test', 'branch')).toBe(false);
        config.metrics.influxdb.enabled = true;
        expect(collectMetricsEnabled(config, 'develop', 'branch')).toBe(true);
        expect(collectMetricsEnabled(config, 'feature/test', 'branch')).toBe(true);
        expect(collectMetricsEnabled(config, 'DEVELOP', 'branch')).toBe(false);
        expect(collectMetricsEnabled(config, 'develop/test', 'branch')).toBe(false);
        expect(influxdbEnabled(config, 'develop', 'tag')).toBe(false);
        expect(influxdbEnabled({}, 'develop', 'branch')).toBe(false);
        expect(influxdbEnabled(null, 'develop', 'branch')).toBe(false);
    });
    it('matches exact branch families', () => {
        expect(branchRules('develop/test')).toEqual({ develop: true, release: false, publish: true });
        expect(branchRules('main')).toEqual({ develop: false, release: true, publish: true });
        expect(branchRules('mainly').publish).toBe(false);
        expect(branchRules('main', 'tag').publish).toBe(false);
    });
});

describe('Initialize workflow output contract', () => {
    it('emits the reporting decision and independent publication and evidence outputs', () => {
        const workspace = mkdtempSync(join(tmpdir(), 'ci-initialize-'));
        const output = join(workspace, 'outputs');
        const summary = join(workspace, 'summary');
        const script = fileURLToPath(new URL('../../ci/src/init.js', import.meta.url));
        try {
            writeFileSync(join(workspace, 'ci-config.yaml'), JSON.stringify({
                version: 1,
                release: { evidence: { enabled: true } },
                metrics: { influxdb: { enabled: true, branches: ['feature/test'] } }
            }));
            for (const [branch, collect, publish, evidence] of [
                ['main', 'true', 'true', 'true'],
                ['develop', 'false', 'true', 'false'],
                ['feature/test', 'true', 'false', 'false'],
                ['other', 'false', 'false', 'false']
            ]) {
                writeFileSync(output, '');
                writeFileSync(summary, '');
                execFileSync(process.execPath, [script], { env: {
                    ...process.env, CI_BUILDER: 'maven', CONFIG_FILE: 'ci-config.yaml',
                    GITHUB_WORKSPACE: workspace, GITHUB_REF_NAME: branch, GITHUB_REF_TYPE: 'branch',
                    GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
                    GITHUB_REPOSITORY: 'bruxless/test', GITHUB_RUN_ID: '123', GITHUB_RUN_NUMBER: '4'
                } });
                const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => {
                    const index = line.indexOf('=');
                    return [line.slice(0, index), line.slice(index + 1)];
                }));
                expect(outputs.collect_metrics).toBe(collect);
                expect(outputs.publish_enabled).toBe(publish);
                expect(outputs.evidence_enabled).toBe(evidence);
                expect(JSON.parse(outputs.config)).not.toHaveProperty('collect_metrics');
                expect(readFileSync(summary, 'utf8')).toContain('CI metrics collection');
            }
        } finally {
            rmSync(workspace, { recursive: true, force: true });
        }
    });
});

describe('Configuration file path', () => {
    it('accepts relative and absolute project paths and rejects invalid paths', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-config-'));
        try {
            const workspace = join(root, 'project');
            mkdirSync(workspace);
            const file = join(workspace, 'ci-config.yaml');
            writeFileSync(file, 'version: 1');
            const outside = join(root, 'outside.yaml');
            writeFileSync(outside, 'version: 1');
            expect(resolveConfigFile('ci-config.yaml', workspace)).toBe(file);
            expect(resolveConfigFile(file, workspace)).toBe(file);
            expect(() => resolveConfigFile('', workspace)).toThrow('config_file is required');
            expect(() => resolveConfigFile('missing.yaml', workspace)).toThrow();
            expect(() => resolveConfigFile('.', workspace)).toThrow('must be a file');
            expect(() => resolveConfigFile(outside, workspace)).toThrow('inside the project workspace');
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});


describe('Runner cleanup', () => {
    it('allows individual jobs to override cleanup defaults', () => {
        const defaults = { cleanup: { build: false, docker_build: false, docker_quality: false, helm_quality: false, docker_build_cache: true } };
        const override = { cleanup: { docker_build: true, docker_quality: true, helm_quality: true, docker_build_cache: false } };

        expect(merge(defaults, override).cleanup).toEqual({
            build: false,
            docker_build: true,
            docker_quality: true,
            helm_quality: true,
            docker_build_cache: false
        });
    });
});


describe('Runner selection', () => {
    it('inherits defaults and replaces label arrays', () => {
        const defaults = { runners: { default: 'ubuntu-26.04', build: null, docker_build: ['self-hosted', 'linux'] } };
        const config = merge(defaults, { runners: { default: 'ubuntu-24.04', docker_build: ['self-hosted', 'linux', 'x64'] } });
        expect(config.runners.build || config.runners.default).toBe('ubuntu-24.04');
        expect(config.runners.docker_build).toEqual(['self-hosted', 'linux', 'x64']);
        expect(merge(config, { runners: { docker_build: null } }).runners.docker_build).toBeNull();
    });
});
