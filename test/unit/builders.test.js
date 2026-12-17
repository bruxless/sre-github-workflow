import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import { builderConfiguration } from '../../ci/src/builders.js';
import { writeMetadata, readMetadata } from '../../ci/src/metadata.js';

const require = createRequire(new URL('../../ci/package.json', import.meta.url));
const { parse } = require('yaml');

describe('Builder configuration', () => {
    for (const [builder, example, mode] of [['maven', 'patientmanager', 'maven'], ['npm', 'webconsole', 'templates']]) {
        it(`loads and validates ${builder} independently`, () => {
            const project = parse(readFileSync(new URL(`../../examples/${example}/.github/ci-config.yaml`, import.meta.url), 'utf8'));
            const config = builderConfiguration(builder, project);
            expect(config.builder).toBe(builder);
            expect(config.preparation.mode).toBe(mode);
            expect(config.runners.build).toEqual(config.runners.default);
            expect(config.security.trivy.build.enabled).toBe(true);
            expect(config.docker.images.length).toBeGreaterThan(0);
            expect(config).not.toHaveProperty(builder === 'npm' ? 'maven' : 'npm');
        });
    }
    for (const builder of ['maven', 'npm']) {
        it(`defaults all ${builder} Trivy targets to HIGH,CRITICAL without changing blocking policies`, () => {
            const { build, docker, helm } = builderConfiguration(builder, {}).security.trivy;
            for (const scan of [build, docker, helm]) expect(scan.severity).toBe('HIGH,CRITICAL');
            expect(build.fail_on_vulnerability).toBe(false);
            expect(docker.fail_on_vulnerability).toBe(true);
            expect(helm.fail_on_misconfiguration).toBe(false);
            expect(build.ignore_unfixed).toBe(false);
            expect(docker.ignore_unfixed).toBe(true);
        });
        it(`supports distinct ${builder} Trivy severity overrides independently`, () => {
            const overrides = { build: 'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL', docker: 'CRITICAL', helm: 'MEDIUM,HIGH,CRITICAL' };
            const trivy = builderConfiguration(builder, {
                security: { trivy: Object.fromEntries(Object.entries(overrides).map(([key, severity]) => [key, { severity }])) }
            }).security.trivy;
            for (const [key, severity] of Object.entries(overrides)) expect(trivy[key].severity).toBe(severity);
            const single = builderConfiguration(builder, { security: { trivy: { build: { severity: 'CRITICAL', fail_on_vulnerability: true } } } }).security.trivy;
            expect(single.build.severity).toBe('CRITICAL');
            expect(single.build.fail_on_vulnerability).toBe(true);
            expect(single.docker.severity).toBe('HIGH,CRITICAL');
            expect(single.helm.severity).toBe('HIGH,CRITICAL');
        });
    }
    it('validates Sonar gate timeout for both builders', () => {
        for (const builder of ['maven', 'npm']) {
            expect(builderConfiguration(builder, {}).security.sonar.timeout).toBe('10m');
            expect(builderConfiguration(builder, { security: { sonar: { timeout: '15m' } } }).security.sonar.timeout).toBe('15m');
            for (const timeout of ['0m', '31m', '600s']) {
                expect(() => builderConfiguration(builder, { security: { sonar: { timeout } } })).toThrow();
            }
        }
    });
    it('supports generic overrides', () => {
        const config = builderConfiguration('maven', {
            runners: { default: ['self-hosted', 'linux'], build: 'ubuntu-24.04' },
            cleanup: { quality: true },
            security: { trivy: { build: { enabled: false, timeout: '10m' } } }
        });
        expect(config.runners.build).toBe('ubuntu-24.04');
        expect(config.runners.quality).toEqual(['self-hosted', 'linux']);
        expect(config.cleanup.quality).toBe(true);
        expect(config.security.trivy.build.enabled).toBe(false);
    });
    it('supports opt-in metrics for both builders with strict timeout validation', () => {
        for (const builder of ['maven', 'npm']) {
            expect(builderConfiguration(builder, {}).metrics.influxdb.enabled).toBe(false);
            expect(builderConfiguration(builder, { metrics: { influxdb: { enabled: true } } }).metrics.influxdb).toEqual({ enabled: true, branches: ['main', 'develop'], timeout: '5s' });
            expect(() => builderConfiguration(builder, { metrics: { influxdb: { timeout: '60s' } } })).toThrow();
        }
    });
    it('validates optional release evidence for both builders', () => {
        for (const builder of ['maven', 'npm']) {
            expect(builderConfiguration(builder, {}).release.evidence).toEqual({ enabled: false, branches: ['main'], retention_days: 90 });
            expect(builderConfiguration(builder, { release: { evidence: { enabled: true, retention_days: 30 } } }).release.evidence).toEqual({ enabled: true, branches: ['main'], retention_days: 30 });
            expect(builderConfiguration(builder, { release: { evidence: { branches: ['main', 'develop'] } } }).release.evidence.branches).toEqual(['main', 'develop']);
            for (const evidence of [{ retention_days: 0 }, { retention_days: 91 }, { enabled: 'true' }, { typo: true }, { branches: 'main' }, { branches: [''] }, { branches: ['main', 'main'] }, { branches: [1] }]) {
                expect(() => builderConfiguration(builder, { release: { evidence } })).toThrow();
            }
        }
    });
    it('rejects obsolete keys and inactive builder settings', () => {
        for (const override of [
            { project_type: 'npm' }, { maven: { java_version: 17 } },
            { runners: { npm_build: 'large' } }, { cleanup: { npm_quality: true } },
            { security: { trivy: { npm: { enabled: false } } } },
            { security: { sbom: { npm: { enabled: false } } } },
            { preparation: { mode: 'templates' } }, { builder: 'npm' }
        ]) expect(() => builderConfiguration('npm', override)).toThrow();
    });
    it('rejects unknown builders and conflicting builder selections', () => {
        expect(() => builderConfiguration('../npm', {})).toThrow('Unsupported builder');
        expect(() => builderConfiguration('npm', { builder: 'maven' })).toThrow();
        expect(() => builderConfiguration('npm', { npm: { node_version: 24 } })).toThrow();
    });
});

describe('Build artifact contract', () => {
    it('writes and validates builder-neutral metadata including future builders', () => {
        const root = mkdtempSync(join(tmpdir(), 'ci-metadata-'));
        try {
            const path = join(root, 'build-metadata.json');
            const project = { artifactId: 'native', name: 'Native app', version: '1.0.0', description: 'C++ application' };
            const gitSha = 'a'.repeat(40);
            writeMetadata(path, 'cmake', project, gitSha);
            expect(readMetadata(path, 'cmake', '1.0.0', gitSha)).toEqual({ builder: 'cmake', gitSha, project });
            expect(() => readMetadata(path, 'npm', '1.0.0', gitSha)).toThrow();
            expect(() => readMetadata(path, 'cmake', '1.0.1', gitSha)).toThrow();
            expect(() => readMetadata(path, 'cmake', '1.0.0', 'b'.repeat(40))).toThrow('Git revision');
            expect(() => writeMetadata(path, 'cmake', project, 'abc')).toThrow('Git revision');
            expect(() => writeMetadata(path, 'cmake', project)).toThrow('Git revision');
        } finally { rmSync(root, { recursive: true, force: true }); }
    });
});
