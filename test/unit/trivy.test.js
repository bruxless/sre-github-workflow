import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanTarget, scanTargets } from '../../ci/src/trivy.js';

const dirs = [];
const originalExitCode = process.exitCode;
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    process.exitCode = originalExitCode;
});

function target(blocking = true) {
    const dir = mkdtempSync(join(tmpdir(), 'trivy-test-'));
    dirs.push(dir);
    return { target: 'example:1', file: join(dir, 'report.sarif'), args: ['image', 'example:1'], blocking };
}

const finding = {
    ruleId: 'CVE-example',
    message: { text: 'Package: example\nInstalled Version: 1\nSeverity: HIGH\nFixed Version: 2' },
    locations: [{ physicalLocation: { artifactLocation: { uri: 'example.jar' } } }]
};

function scanner(status, results) {
    return (command, args) => {
        expect(command).toBe('trivy');
        expect(args.at(-1)).toBe('example:1');
        writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ version: '2.1.0', runs: [{ results }] }));
        return { status };
    };
}

describe('Trivy reporting', () => {
    it('passes the existing ignore file explicitly without changing its contents', () => {
        const t = target();
        t.ignoreFile = join(dirs.at(-1), 'trivyignore.txt');
        const content = 'CVE-example exp:2027-01-01\n';
        writeFileSync(t.ignoreFile, content);
        const result = scanTarget(t, (command, args) => {
            expect(args[args.indexOf('--ignorefile') + 1]).toBe(t.ignoreFile);
            expect(readFileSync(t.ignoreFile, 'utf8')).toBe(content);
            return scanner(0, [])(command, args);
        });
        expect(result.status).toBe('passed');
    });
    it('does not require an optional ignore file', () => {
        const t = target();
        t.ignoreFile = join(dirs.at(-1), 'missing');
        const result = scanTarget(t, (command, args) => {
            expect(args).not.toContain('--ignorefile');
            return scanner(0, [])(command, args);
        });
        expect(result.status).toBe('passed');
    });
    it('distinguishes blocking vulnerabilities from scanner errors', () => {
        const result = scanTarget(target(), scanner(10, [finding]));
        expect(result.status).toBe('blocked');
        expect(result.findings[0]).toMatchObject({ id: 'CVE-example', severity: 'HIGH', package: 'example', installed: '1', fixed: '2', location: 'example.jar' });
        expect(scanTarget(target(), scanner(1, [])).status).toBe('error');
    });
    it('preserves informational and successful scan outcomes', () => {
        expect(scanTarget(target(false), scanner(0, [finding])).status).toBe('warning');
        expect(scanTarget(target(), scanner(0, [])).status).toBe('passed');
    });
    it('rejects missing, stale, malformed or inconsistent reports', () => {
        const t = target();
        writeFileSync(t.file, JSON.stringify({ version: '2.1.0', runs: [{ results: [] }] }));
        expect(scanTarget(t, () => ({ status: 0 })).status).toBe('error');
        expect(scanTarget(target(), scanner(10, [])).status).toBe('error');
        expect(scanTarget(target(), scanner(0, [finding])).status).toBe('error');
        expect(scanTarget(target(), scanner(0, null)).status).toBe('error');
    });
    it('reports all targets and writes a job summary before failing', () => {
        const first = target();
        const second = target();
        const summary = first.file + '.md';
        let count = 0;
        const result = scanTargets('Docker scan', [first, second], (...args) => scanner(...(++count === 1 ? [10, [finding]] : [0, []]))(...args), summary);
        expect(result.map(item => item.status)).toEqual(['blocked', 'passed']);
        expect(process.exitCode).toBe(1);
        expect(readFileSync(summary, 'utf8')).toContain('CVE-example');
        expect(readFileSync(summary, 'utf8')).toContain('1 blocked, 0 execution error(s)');
    });
    it('reads Helm rule severity and description without inventing package fields', () => {
        const helm = { ruleId: 'AVD-example', message: { text: 'Container runs as root' } };
        const result = scanTarget(target(false), (command, args) => {
            writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ version: '2.1.0', runs: [{ tool: { driver: { rules: [{ id: 'AVD-example', properties: { tags: ['HIGH'] } }] } }, results: [helm] }] }));
            return { status: 0 };
        });
        expect(result.findings[0]).toMatchObject({ id: 'AVD-example', severity: 'HIGH', package: '', description: 'Container runs as root' });
    });
});
