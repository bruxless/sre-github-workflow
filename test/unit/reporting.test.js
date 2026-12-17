import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { annotation, lintLines, operation, summary } from '../../ci/src/reporting.js';

const runtime = fileURLToPath(new URL('../../ci/src/runtime.js', import.meta.url));
const testSummary = fileURLToPath(new URL('../../ci/src/test-summary.py', import.meta.url));
const sarif = { version: '2.1.0', runs: [{ results: [{ ruleId: 'DL3008', level: 'warning', message: { text: 'Pin versions' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'Dockerfile' }, region: { startLine: 12 } } }] }] }] };

function temporaryDirectory(callback) {
    const root = mkdtempSync(join(tmpdir(), 'ci-reporting-'));
    try { return callback(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('Readable CI diagnostics', () => {
    it('shows SARIF rule, severity, location and message', () => {
        expect(lintLines(sarif, 'app/target/Dockerfile')).toEqual(['warning DL3008 — app/target/Dockerfile:12 — Pin versions']);
        expect(() => lintLines({})).toThrow('Invalid SARIF');
    });
    it('prints ESLint findings from the SARIF file after lint fails', () => temporaryDirectory(root => {
        mkdirSync(join(root, 'target'), { recursive: true });
        const report = { version: '2.1.0', runs: [{ results: [{ ruleId: 'no-unused-vars', level: 'error', message: { text: 'Unused variable' }, locations: [{ physicalLocation: { artifactLocation: { uri: 'src/app.js' }, region: { startLine: 42 } } }] }] }] };
        writeFileSync(join(root, 'target/eslint_npm.sarif'), JSON.stringify(report));
        const result = spawnSync(process.execPath, [runtime, 'eslint-summary'], { cwd: root, env: { ...process.env, RUNNER_TEMP: root, CI_CONFIG: '{}', GITHUB_STEP_SUMMARY: join(root, 'summary.md') }, encoding: 'utf8' });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('1 error(s), 0 warning(s)');
        expect(result.stdout).toContain('error no-unused-vars — src/app.js:42 — Unused variable');
        expect(readFileSync(join(root, 'summary.md'), 'utf8')).toContain('ESLint findings');
    }));
    it('escapes annotations and closes log groups even on failure', () => {
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            annotation('error', '100%\nfailed');
            expect(log).toHaveBeenCalledWith('::error::100%25%0Afailed');
            expect(() => operation('Build app', () => { throw new Error('exit code 1'); })).toThrow('Build app: exit code 1');
            expect(log).toHaveBeenCalledWith('::endgroup::');
        } finally { log.mockRestore(); }
    });
    it('writes safe plain-text summaries and does not fail on summary I/O errors', () => temporaryDirectory(root => {
        const path = join(root, 'summary.md');
        summary('Test', ['line\n::error::fake'], path);
        expect(readFileSync(path, 'utf8')).toContain('    line ::error::fake');
        expect(() => summary('Test', ['line'], root)).not.toThrow();
    }));
    it('reports all Dockerfiles even when the first lint fails', () => temporaryDirectory(root => {
        const images = ['first', 'second'].map(name => ({ name, dockerfile: `${name}.Dockerfile`, context: '.', namespace: 'bruxless', publish: true }));
        for (const image of images) writeFileSync(join(root, image.dockerfile), 'FROM scratch\n');
        const docker = join(root, 'docker');
        writeFileSync(docker, `#!/bin/bash\ncat >/dev/null\nprintf '%s' '${JSON.stringify(sarif)}'\nexit 1\n`, { mode: 0o755 });
        const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, RUNNER_TEMP: root, GITHUB_STEP_SUMMARY: join(root, 'summary.md'), CI_CONFIG: JSON.stringify({ docker: { images }, security: { hadolint: { enabled: true, failure_threshold: 'warning' } } }) };
        const result = spawnSync(process.execPath, [runtime, 'docker-lint'], { cwd: root, env, encoding: 'utf8' });
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('first.Dockerfile:12');
        expect(result.stdout).toContain('second.Dockerfile:12');
        expect(readFileSync(join(root, 'summary.md'), 'utf8')).toContain('second.Dockerfile');
    }));
    it('records partial publication and does not push remaining images', () => temporaryDirectory(root => {
        const images = ['first', 'second', 'third'].map(name => ({ name, namespace: 'bruxless', publish: true }));
        mkdirSync(join(root, 'ci-transfer/docker'), { recursive: true });
        writeFileSync(join(root, 'ci-transfer/docker/manifest.json'), JSON.stringify({ version: '1.0.0', images: images.map(image => ({ name: image.name, local_ref: `bruxless/${image.name}:1.0.0`, image_id: 'sha256:example' })) }));
        mkdirSync(join(root, 'ci-reports/publication'), { recursive: true });
        writeFileSync(join(root, 'ci-reports/publication/publication.json'), JSON.stringify({ images: [], charts: [] }));
        writeFileSync(join(root, 'docker'), `#!/bin/bash\nif [[ "$1" == image ]]; then echo sha256:example; fi\nif [[ "$1" == push && "$2" == */second:* ]]; then exit 1; fi\nif [[ "$1" == push ]]; then echo 'digest: sha256:${'a'.repeat(64)} size: 123'; fi\n`, { mode: 0o755 });
        const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, RUNNER_TEMP: root, PROJECT_VERSION: '1.0.0', ECR_URL: 'example.com', GITHUB_STEP_SUMMARY: join(root, 'summary.md'), CI_CONFIG: JSON.stringify({ docker: { images }, security: { sbom: { docker: { enabled: false } }, trivy: { docker: { enabled: false } } } }) };
        const result = spawnSync(process.execPath, [runtime, 'publish-docker'], { cwd: root, env, encoding: 'utf8' });
        const report = readFileSync(join(root, 'summary.md'), 'utf8');
        expect(result.status).toBe(1);
        expect(report).toContain('Published: example.com/first:1.0.0');
        expect(report).toContain('Publication not confirmed: example.com/second:1.0.0');
        expect(report).toContain('Not attempted: example.com/third:1.0.0');
        expect(result.stdout).not.toContain('docker push example.com/third');
        expect(JSON.parse(readFileSync(join(root, 'ci-reports/publication/publication.json'), 'utf8')).images).toHaveLength(1);
    }));
    it('counts JUnit test cases once, including nested Cypress suites', () => temporaryDirectory(root => {
        const dir = join(root, 'target/tests/cypress');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'junit-example.xml'), '<testsuites tests="2"><testsuite tests="2"><testcase name="passes"/><testcase name="fails" classname="Example"><failure/></testcase></testsuite></testsuites>');
        const result = spawnSync('python3', [testSummary, 'npm'], { cwd: root, env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, 'summary.md') }, encoding: 'utf8' });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Total: 2 tests, 1 failures, 0 errors, 0 skipped');
        expect(result.stdout).toContain('Example.fails');
    }));
});
