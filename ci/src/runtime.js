import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute, basename } from 'node:path';
// All commands share the normalized configuration and the version produced by the build job.
const env = process.env;
const config = JSON.parse(env.CI_CONFIG || '{}');
const version = env.PROJECT_VERSION;
const reports = resolve(env.RUNNER_TEMP, 'ci-reports');
const transfer = resolve(env.RUNNER_TEMP, 'ci-transfer');
mkdirSync(reports, { recursive: true });
mkdirSync(transfer, { recursive: true });

/** Execute a CLI command and fail immediately on a non-zero exit status. */
function run(cmd, args, options = {}) {
    console.log(`> ${cmd} ${args.join(' ')}`);
    const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
    if (result.error || result.status !== 0) {
        throw new Error(`${cmd} failed (${result.status}): ${result.error ?? ''}`);
    }
    return result;
}

function capture(cmd, args) {
    return run(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).stdout.trim();
}

/** Resolve generated build inputs and reject paths outside the project. */
function pathInWorkspace(path) {
    const root = realpathSync(process.cwd());
    const actual = realpathSync(path);
    const rel = relative(root, actual);
    if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw new Error(`Outside workspace: ${path}`);
    return actual;
}

function imageReference(image) {
    return `${image.namespace}/${image.name}:${version}`;
}

function imageId(reference) {
    return capture('docker', ['image', 'inspect', '--format', '{{.Id}}', reference]);
}

function report(name) {
    return resolve(reports, name);
}

/** Locate the single packaged chart in a transfer directory. */
function chartArchive(dir) {
    const archives = readdirSync(dir).filter(f => f.endsWith('.tgz'));
    if (archives.length !== 1) throw new Error(`Expected one chart archive in ${dir}`);
    return resolve(dir, archives[0]);
}

/** Intermediate images are built and linted but not exported or published. */
function publishableImages() {
    return config.docker.images.filter(image => image.publish);
}

/** Use the native Trivy exit code to enforce the effective security policy. */
function trivy(kind, target, file, policy, extraArgs = []) {
    if (!policy.enabled) return;
    const args = [
        kind,
        '--scanners', 'vuln',
        '--severity', policy.severity,
        '--timeout', policy.timeout,
        '--exit-code', policy.fail_on_vulnerability ? '1' : '0',
        '--format', 'sarif',
        '--output', file
    ];
    if (kind === 'image') args.push('--image-src', 'docker', '--pkg-types', 'os,library');
    else args.push('--pkg-types', 'library');
    args.push(...extraArgs);
    if (policy.ignore_unfixed) args.push('--ignore-unfixed');
    run('trivy', [...args, target]);
}
/** Validate the transferred manifest and local image identities. */
function verifyDockerImages() {
    const manifest = JSON.parse(readFileSync(resolve(transfer, 'docker/manifest.json'), 'utf8'));
    const expected = publishableImages();
    if (manifest.version !== version || manifest.images.length !== expected.length) throw new Error('Unexpected image manifest');
    for (const image of expected) {
        const entry = manifest.images.find(i => i.name === image.name && i.local_ref === imageReference(image));
        if (!entry || imageId(entry.local_ref) !== entry.image_id) throw new Error(`Image identity mismatch: ${image.name}`);
    }
}

// Each command corresponds to a named step in a reusable workflow.
const commands = {
    'build-scan': () => trivy('fs', '.', report('trivy-build.sarif'), config.security.trivy.build, process.argv.slice(3)),
    'docker-lint': () => {
        for (const image of config.docker.images) {
            pathInWorkspace(image.context);
            const file = pathInWorkspace(image.dockerfile);
            if (!config.security.hadolint.enabled) continue;
            // The image defines CMD, not ENTRYPOINT. Specify the executable explicitly.
            const result = spawnSync('docker', [
                'run', '--rm', '-i',
                'hadolint/hadolint:v2.14.0', '/bin/hadolint',
                '--format', 'sarif',
                '--failure-threshold', config.security.hadolint.failure_threshold,
                '-'
            ], {
                input: readFileSync(file),
                encoding: 'utf8',
                maxBuffer: 32 * 1024 * 1024
            });

            if (result.stdout) {
                writeFileSync(report(`hadolint-${image.name}.sarif`), result.stdout);
            }
            if (result.stderr) {
                console.error(result.stderr);
            }
            if (result.error || result.status !== 0) {
                throw new Error(`Hadolint failed: ${image.name} (exit ${result.status}): ${result.error ?? ''}`);
            }
        }
    },

    // Do not parallelize: later Dockerfiles can refer to earlier local images.
    'docker-build': () => {
        for (const image of config.docker.images) {
            const args = ['build', '-t', imageReference(image), '-f', pathInWorkspace(image.dockerfile)];
            for (const [key, value] of Object.entries(image.build_args)) args.push('--build-arg', `${key}=${value}`);
            if (image.target) args.push('--target', image.target);
            run('docker', [...args, pathInWorkspace(image.context)]);
        }
    },
    'docker-sbom': () => {
        if (!config.security.sbom.docker.enabled) return;
        for (const image of publishableImages()) run('syft', [`docker:${imageReference(image)}`, '-o', `cyclonedx-json=${report(`docker-sbom-${image.name}.json`)}`]);
    },

    // Finish all image scans before reporting blocking vulnerabilities or tool failures.
    'docker-scan': () => {
        const failures = [];
        for (const image of publishableImages()) {
            try {
                trivy('image', imageReference(image), report(`trivy-docker-${image.name}.sarif`), config.security.trivy.docker);
            } catch (error) {
                failures.push(error.message);
            }
        }
        if (failures.length) throw new Error(failures.join('\n'));
    },

    // Export one archive to preserve shared layers and avoid an uncompressed TAR on disk.
    'docker-export': () => {
        const images = publishableImages().map(image => ({
            name: image.name,
            local_ref: imageReference(image),
            image_id: imageId(imageReference(image))
        }));
        writeFileSync(resolve(transfer, 'manifest.json'), JSON.stringify({ version, images }, null, 2));
        if (images.length) run('bash', ['-o', 'pipefail', '-c', 'docker save "$@" | gzip -1 > "$ARCHIVE"', 'export', ...images.map(i => i.local_ref)], { env: { ...env, ARCHIVE: resolve(transfer, 'docker-images.tar.gz') } });
    },
    'docker-import': () => {
        const archive = resolve(transfer, 'docker/docker-images.tar.gz');
        if (publishableImages().length) {
            run('docker', ['load', '--input', archive]);
        }
        verifyDockerImages();
        if (existsSync(archive)) run('rm', ['-f', archive]);
    },
    'helm-build': () => {
        for (const chart of config.helm.charts) {
            const path = pathInWorkspace(chart.path);
            const dest = resolve(transfer, chart.name);
            mkdirSync(dest, { recursive: true });
            run('helm', ['package', path, '--destination', dest]);
            // Verify that the actual packaged chart can be rendered with its default values.
            capture('helm', ['template', chart.name, chartArchive(dest)]);
        }
    },

    'helm-lint': () => {
        for (const chart of config.helm.charts) {
            run('helm', ['lint', chartArchive(resolve(transfer, 'helm', chart.name))]);
        }
    },
    'helm-scan': () => {
        const policy = config.security.trivy.helm;
        if (!policy.enabled) return;
        const failures = [];
        for (const chart of config.helm.charts) {
            try {
                run('trivy', ['config', '--severity', policy.severity, '--timeout', policy.timeout,
                    '--exit-code', policy.fail_on_misconfiguration ? '1' : '0', '--format', 'sarif',
                    '--output', report(`trivy-helm-${chart.name}.sarif`),
                    resolve(transfer, 'helm', chart.name)]);
            } catch (error) {
                failures.push(error.message);
            }
        }
        if (failures.length) throw new Error(failures.join('\n'));
    },

    // Verify every imported image before publishing any of them.
    'publish-docker': () => {
        verifyDockerImages();
        const expected = publishableImages();
        for (const image of expected) {
            const remote = `${env.ECR_URL}/${image.name}:${version}`;
            run('docker', ['tag', imageReference(image), remote]);
            run('docker', ['push', remote]);
        }
    },
    'publish-helm': () => {
        const files = config.helm.charts.filter(c => c.publish).map(chart => {
            const dir = resolve(transfer, 'helm', chart.name);
            return chartArchive(dir);
        });
        for (const file of files) run('helm', ['push', file, `oci://${env.ECR_URL}`]);
    },

    // Reuse an existing GitHub release on retries, replacing its report assets.
    'release': () => {
        const changelog = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
        const start = changelog.findIndex(line => line.startsWith('## ') && line.includes(`[${version}]`));
        if (start < 0) throw new Error(`Missing changelog section for ${version}`);
        const end = changelog.findIndex((line, index) => index > start && line.startsWith('## '));
        const notes = resolve(transfer, 'release-notes.md');
        writeFileSync(notes, changelog.slice(start + 1, end < 0 ? undefined : end).join('\n'));
        const dir = resolve(transfer, 'reports');
        const files = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(f => resolve(dir, f)).filter(f => statSync(f).isFile()) : [];
        const names = files.map(f => basename(f));
        if (new Set(names).size !== names.length) throw new Error('Duplicate release asset names');
        const existing = spawnSync('gh', ['release', 'view', version], { stdio: 'ignore' });
        if (existing.status === 0) {
            run('gh', ['release', 'edit', version, '--notes-file', notes]);
            if (files.length) run('gh', ['release', 'upload', version, '--clobber', ...files]);
        } else run('gh', ['release', 'create', version, '--target', env.GITHUB_SHA, '--notes-file', notes, ...files]);
    }
};
if (!Object.hasOwn(commands, process.argv[2])) throw new Error('Unknown command');
commands[process.argv[2]]();
