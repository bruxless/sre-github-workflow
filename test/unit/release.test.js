import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const script = fileURLToPath(new URL('../../ci/src/release.sh', import.meta.url));
const versionScript = fileURLToPath(new URL('../../ci/src/maven-version.sh', import.meta.url));

function fixture(callback) {
    const root = mkdtempSync(join(tmpdir(), 'ci-release-'));
    try {
        const bin = join(root, 'bin');
        mkdirSync(bin);
        // A deterministic Maven stub: no network or Maven installation is needed.
        writeFileSync(join(bin, 'mvn'), `#!/bin/bash\nset -eu\ncase " $* " in\n *help:evaluate*) printf '\\033[32m%s\\033[0m' "$(cat pom.xml)" ;;\n *versions:set*) for arg in "$@"; do case "$arg" in -DremoveSnapshot) sed -i 's/-SNAPSHOT//' pom.xml ;; -DnewVersion=*) printf '%s' "\${arg#*=}" > pom.xml ;; esac; done ;;\n *release:update-versions*) printf '1.0.1-SNAPSHOT' > pom.xml ;;\n *) exit 2 ;;\nesac\n`, { mode: 0o755 });
        const repo = join(root, 'repo');
        mkdirSync(repo);
        const output = join(root, 'output');
        const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, POM_FILE: 'pom.xml', SOURCE_BRANCH: 'develop', DESTINATION_BRANCH: 'main', SOURCE_VERSION: '', DESTINATION_VERSION: '', GITHUB_OUTPUT: output, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
        const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git('init', '-b', 'main');
        git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.com');
        writeFileSync(join(repo, 'pom.xml'), '1.0.0-SNAPSHOT');
        writeFileSync(join(repo, 'README.md'), '> version: 1.0.0-SNAPSHOT\n');
        writeFileSync(join(repo, 'CHANGELOG.md'), '[1.0.0]\n');
        git('add', '.'); git('commit', '-m', 'Initial');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
        callback({ repo, output, env, git });
    } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('Release preparation', () => {
    it('creates a local release tag and advances develop without remote writes', () => fixture(({ repo, output, env, git }) => {
        const result = spawnSync('bash', [script], { cwd: repo, env, encoding: 'utf8' });
        expect(result.status, result.stderr).toBe(0);
        expect(git('show', 'main:pom.xml')).toBe('1.0.0');
        expect(git('show', 'develop:pom.xml')).toBe('1.0.1-SNAPSHOT');
        expect(git('cat-file', '-t', '1.0.0')).toBe('tag');
        expect(git('show', '1.0.0:README.md')).toBe('> version: 1.0.0');
        expect(readFileSync(output, 'utf8')).toBe('destination_version=1.0.0\nsource_version=1.0.1-SNAPSHOT\n');
    }));
    it('rejects a missing changelog entry before tagging', () => fixture(({ repo, env, git }) => {
        writeFileSync(join(repo, 'CHANGELOG.md'), 'Missing release\n');
        git('add', '.'); git('commit', '-m', 'Remove changelog entry');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD'); git('update-ref', 'refs/remotes/origin/develop', 'HEAD');
        const result = spawnSync('bash', [script], { cwd: repo, env, encoding: 'utf8' });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('CHANGELOG should be updated');
        expect(git('tag')).toBe('');
    }));
    it('strips ANSI formatting and rejects multiline Maven output', () => fixture(({ repo, env }) => {
        const read = () => spawnSync('bash', ['-c', 'source "$1"; maven_version', 'bash', versionScript], { cwd: repo, env, encoding: 'utf8' });
        expect(read().stdout).toBe('1.0.0-SNAPSHOT\n');
        writeFileSync(join(repo, 'pom.xml'), '1.0.0\ninvalid');
        expect(read().status).not.toBe(0);
    }));
});
