import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { merge, normalize, branchRules, evidenceEnabled, resolveConfigFile } from '../../ci/src/config.js';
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
    it('matches exact branch families', () => {
        expect(branchRules('develop/test')).toEqual({ develop: true, release: false, publish: true });
        expect(branchRules('main')).toEqual({ develop: false, release: true, publish: true });
        expect(branchRules('mainly').publish).toBe(false);
        expect(branchRules('main', 'tag').publish).toBe(false);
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
