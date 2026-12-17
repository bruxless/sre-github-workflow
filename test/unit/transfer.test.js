import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const runtime = fileURLToPath(new URL('../../ci/src/runtime.js', import.meta.url));
const checksums = fileURLToPath(new URL('../../ci/src/transfer-checksums.sh', import.meta.url));
const version = '1.0.0';
const digest = `sha256:${'a'.repeat(64)}`;
const id = `sha256:${'b'.repeat(64)}`;
const hash = value => createHash('sha256').update(value).digest('hex');

function fixture(callback) {
    const root = mkdtempSync(join(tmpdir(), 'ci-transfer-test-'));
    try { callback(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
function execute(root, config, command, overrides = {}) {
    const env = { ...process.env, RUNNER_TEMP: root, PROJECT_VERSION: version, GITHUB_OUTPUT: join(root, 'outputs'),
        ECR_URL: '', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', COSIGN_KMS_KEY: '',
        PATH: `${root}:${process.env.PATH}`, CI_CONFIG: JSON.stringify(config), ...overrides };
    return spawnSync(process.execPath, [runtime, command], { cwd: root, env, encoding: 'utf8' });
}
function write(root, file, value) {
    const path = join(root, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, value);
}

describe('Integrity and publication provenance', () => {
    it('verifies transferred bytes and rejects changed, extra or missing files', () => fixture(root => {
        const check = operation => spawnSync('bash', [checksums, operation, root], { encoding: 'utf8' });
        write(root, 'archive.tar', 'build');
        write(root, 'chart/chart.tgz', 'chart');
        write(root, 'trivyignore.txt', 'CVE-example exp:2027-01-01\n');
        expect(check('write').status).toBe(0);
        expect(check('verify').status).toBe(0);
        write(root, 'trivyignore.txt', 'changed');
        expect(check('verify').status).toBe(1);
        write(root, 'trivyignore.txt', 'CVE-example exp:2027-01-01\n');
        write(root, 'extra', 'unexpected');
        expect(check('verify').status).toBe(1);
        rmSync(join(root, 'extra'));
        rmSync(join(root, 'chart/chart.tgz'));
        expect(check('verify').status).toBe(1);
    }));
    it('requires AWS configuration only for publishable items', () => fixture(root => {
        const empty = { docker: { images: [{ publish: false }] }, helm: { charts: [{ publish: false }] } };
        expect(execute(root, empty, 'registry-config').status).toBe(0);
        expect(readFileSync(join(root, 'outputs'), 'utf8')).toContain('docker=false\nhelm=false');
        empty.helm.charts[0].publish = true;
        const result = execute(root, empty, 'registry-config');
        expect(result.status).toBe(1);
        expect(result.stdout).toContain('Missing registry configuration: ECR_URL, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY');
    }));
    it('binds SBOM hashes to the actual pushed digest and signs by digest, not by tag', () => fixture(root => {
        const image = { name: 'app', namespace: 'bruxless', publish: true };
        const config = { docker: { images: [image] }, helm: { charts: [] }, security: { sbom: { docker: { enabled: false } }, trivy: { docker: { enabled: true } } } };
        const sbom = '{"components":[]}';
        write(root, 'ci-transfer/docker/manifest.json', JSON.stringify({ version, images: [{ name: 'app', local_ref: `bruxless/app:${version}`, image_id: id }] }));
        write(root, 'ci-transfer/reports/build-metadata/build-metadata.json', JSON.stringify({ gitSha: 'c'.repeat(40) }));
        write(root, 'docker-quality/docker-sbom-app.json', sbom);
        write(root, 'docker-quality/docker-sbom-identities.json', JSON.stringify({ version, images: [{ name: 'app', image_id: id, file: 'docker-sbom-app.json', sha256: hash(sbom) }] }));
        write(root, 'docker', `#!/bin/bash\nif [[ "$1" == image ]]; then echo '${id}'; fi\nif [[ "$1" == push ]]; then echo 'digest: ${digest} size: 123'; fi\n`);
        write(root, 'cosign', '#!/bin/bash\nprintf "%s\\n" "$@" > "$RUNNER_TEMP/cosign-args"\n');
        for (const command of ['docker', 'cosign']) spawnSync('chmod', ['+x', join(root, command)]);
        const env = { ECR_URL: 'example.com', AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret', COSIGN_KMS_KEY: 'awskms:///alias/ci' };
        expect(execute(root, config, 'registry-config', env).status).toBe(0);
        write(root, 'docker-quality/docker-sbom-app.json', 'tampered');
        const invalid = execute(root, config, 'publish-docker', env);
        expect(invalid.status).toBe(1);
        expect(invalid.stdout).toContain('SBOM identity/checksum mismatch');
        expect(invalid.stdout).not.toContain('docker push');
        write(root, 'docker-quality/docker-sbom-app.json', sbom);
        expect(execute(root, config, 'publish-docker', env).status).toBe(0);
        expect(execute(root, config, 'sign-docker', env).status).toBe(0);
        expect(execute(root, config, 'publication-checksums', env).status).toBe(0);
        const record = JSON.parse(readFileSync(join(root, 'ci-reports/publication/publication.json'), 'utf8'));
        expect(record.images[0]).toMatchObject({ repository: 'example.com/app', digest, image_id: id, sbom: { sha256: hash(sbom) }, signature: 'signed' });
        const args = readFileSync(join(root, 'cosign-args'), 'utf8');
        expect(args).toContain(`example.com/app@${digest}`);
        expect(args).toContain('--tlog-upload=false');
        expect(readFileSync(join(root, 'ci-reports/publication/subjects.sha256'), 'utf8')).toContain(`${digest.slice(7)}  example.com/app`);
    }));
});
