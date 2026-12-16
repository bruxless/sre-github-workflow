import { annotation, clean, lintLines, operation, reportLint, summary } from './reporting.js';
import { scanTargets } from './trivy.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, copyFileSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, realpathSync } from 'node:fs';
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
        throw new Error(`${cmd} failed: ${result.error?.message ?? (result.signal ? `terminated by ${result.signal}` : `exit code ${result.status}`)}`);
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

// Transfer the project's optional ignore file with existing distribution artifacts.
// A non-hidden name avoids upload-artifact's default exclusion of dotfiles.
function exportTrivyIgnore() {
    const source = resolve(env.GITHUB_WORKSPACE || process.cwd(), '.trivyignore');
    const destination = resolve(transfer, 'trivyignore.txt');
    if (existsSync(source)) copyFileSync(source, destination);
    else rmSync(destination, { force: true });
}

/** Intermediate images are built and linted but not exported or published. */
function publishableImages() {
    return config.docker.images.filter(image => image.publish);
}

/** Build a Trivy target using the normalized security policy. */
function vulnerabilityTarget(kind, target, file, policy, extraArgs = []) {
    const args = [kind, '--scanners', 'vuln', '--severity', policy.severity, '--timeout', policy.timeout];
    if (kind === 'image') args.push('--image-src', 'docker', '--pkg-types', 'os,library');
    else args.push('--pkg-types', 'library');
    args.push(...extraArgs);
    if (policy.ignore_unfixed) args.push('--ignore-unfixed');
    return { target, file, args: [...args, target], blocking: policy.fail_on_vulnerability };
}
/** Validate the transferred manifest and local image identities. */
function verifyDockerImages() {
    const manifest = JSON.parse(readFileSync(resolve(transfer, 'docker/manifest.json'), 'utf8'));
    const expected = publishableImages();
    if (manifest.version !== version || manifest.images.length !== expected.length) throw new Error('Unexpected image manifest');
    for (const image of expected) {
        const entry = manifest.images.find(i => i.name === image.name && i.local_ref === imageReference(image));
        if (!entry || imageId(entry.local_ref) !== entry.image_id) throw new Error(`Image identity mismatch: ${imageReference(image)}`);
        console.log(`✅ Image identity verified: ${imageReference(image)}`);
    }
}

// Preserve fail-fast publication and record confirmed pushes before an error.
function publishItems(title, items, label, push) {
    const lines = [];
    let completed = 0;
    try {
        for (const item of items) {
            operation(`Publish ${label(item)}`, () => push(item));
            lines.push(`✅ Published: ${label(item)}`);
            completed++;
        }
    } catch (error) {
        lines.push(`❌ Publication not confirmed: ${label(items[completed])}`);
        lines.push(...items.slice(completed + 1).map(item => `⏭️ Not attempted: ${label(item)}`));
        if (completed) annotation('warning', `Partial publication: ${completed} of ${items.length} push(es) succeeded before the failure. Published artifacts are not rolled back.`);
        throw error;
    } finally {
        console.log(`${title}: ${completed}/${items.length} push(es) confirmed`);
        summary(title, lines);
    }
}

// Each command corresponds to a named step in a reusable workflow.
const commands = {
    'eslint-summary': () => {
        const file = 'target/eslint_npm.sarif';
        if (existsSync(file)) reportLint(file);
        else console.log('ESLint SARIF report unavailable; refer to the lint step output.');
    },
    'sbom-summary': () => {
        const file = 'target/bom.json';
        if (!existsSync(file)) {
            console.log('CycloneDX JSON report unavailable; see the SBOM artifacts if generated.');
            return;
        }
        const components = JSON.parse(readFileSync(file, 'utf8')).components;
        const message = Array.isArray(components) ? `${components.length} components in ${file}` : `Component count unavailable in ${file}`;
        console.log(message);
        summary('Build SBOM', [message]);
    },
    'build-scan': () => {
        const policy = config.security.trivy.build;
        if (policy.enabled) scanTargets('Build vulnerability scan', [
            vulnerabilityTarget('fs', '.', report('trivy-build.sarif'), policy, process.argv.slice(3))
        ]);
    },
    'docker-lint': () => {
        const failures = [];
        const lines = [];
        for (const image of config.docker.images) {
            const label = `${image.name} (${image.dockerfile})`;
            try {
                pathInWorkspace(image.context);
                const file = pathInWorkspace(image.dockerfile);
                if (!config.security.hadolint.enabled) {
                    lines.push(`⏭️ ${label}: lint disabled`);
                    continue;
                }
                console.log(`\nLinting ${label} (threshold: ${config.security.hadolint.failure_threshold})`);
                // The image defines CMD, not ENTRYPOINT. Specify the executable explicitly.
                const result = spawnSync('docker', [
                    'run', '--rm', '-i',
                    'hadolint/hadolint:v2.14.0', '/bin/hadolint',
                    '--format', 'sarif',
                    '--failure-threshold', config.security.hadolint.failure_threshold,
                    '-'
                ], { input: readFileSync(file), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
                const output = report(`hadolint-${image.name}.sarif`);
                if (result.stdout) writeFileSync(output, result.stdout);
                if (result.stderr) console.error(result.stderr);
                let findings = [];
                let reportAvailable = false;
                if (result.stdout) {
                    try {
                        findings = lintLines(JSON.parse(result.stdout), image.dockerfile);
                        reportAvailable = true;
                    } catch (error) {
                        annotation('warning', `${label}: unable to display lint findings: ${error.message}`);
                    }
                }
                for (const finding of findings) console.log(`  ${clean(finding)}`);
                lines.push(...findings.map(finding => `  ${finding}`));
                if (result.error || result.signal || result.status !== 0) {
                    throw new Error(`${result.error?.message ?? (result.signal ? `terminated by ${result.signal}` : `exit code ${result.status}`)}; see ${basename(output)} if available`);
                }
                const message = `${!reportAvailable || findings.length ? '⚠️' : '✅'} ${label}: ${reportAvailable ? `${findings.length} reported finding(s)` : 'lint report unavailable'}; lint command passed`;
                lines.push(message);
                console.log(message);
            } catch (error) {
                const message = `${label}: ${error.message}`;
                lines.push(`❌ ${message}`);
                failures.push(message);
                annotation('error', message);
            }
        }
        summary('Dockerfile lint', lines);
        if (failures.length) {
            console.error(`Dockerfile validation failed for ${failures.length} image(s). See the lint findings above.`);
            process.exitCode = 1;
        }
    },

    // Do not parallelize: later Dockerfiles can refer to earlier local images.
    'docker-build': () => {
        const lines = [];
        try {
            for (const [index, image] of config.docker.images.entries()) {
                const reference = imageReference(image);
                operation(`Build image ${index + 1}/${config.docker.images.length}: ${reference}`, () => {
                    console.log(`Dockerfile: ${clean(image.dockerfile)}\nContext: ${clean(image.context)}\nPublish: ${image.publish ? 'yes' : 'no (intermediate)'}`);
                    const args = ['build', '-t', reference, '-f', pathInWorkspace(image.dockerfile)];
                    for (const [key, value] of Object.entries(image.build_args)) args.push('--build-arg', `${key}=${value}`);
                    if (image.target) args.push('--target', image.target);
                    const start = Date.now();
                    run('docker', [...args, pathInWorkspace(image.context)]);
                    const size = spawnSync('docker', ['image', 'inspect', '--format', '{{.Size}}', reference], { encoding: 'utf8', timeout: 10000 });
                    const bytes = size.status === 0 ? Number(size.stdout.trim()) : NaN;
                    lines.push(`✅ ${reference} — ${image.publish ? 'publishable' : 'intermediate'} — ${((Date.now() - start) / 1000).toFixed(1)}s${Number.isFinite(bytes) ? ` — ${(bytes / 1048576).toFixed(1)} MiB` : ''}`);
                });
            }
        } catch (error) {
            lines.push(`❌ ${error.message}`, 'Remaining images were not built.');
            throw error;
        } finally {
            summary('Docker build', lines);
        }
    },
    'docker-sbom': () => {
        if (!config.security.sbom.docker.enabled) return;
        const lines = [];
        try {
            for (const image of publishableImages()) {
                const file = report(`docker-sbom-${image.name}.json`);
                operation(`Generate SBOM for ${imageReference(image)}`, () => {
                    run('syft', [`docker:${imageReference(image)}`, '-o', `cyclonedx-json=${file}`]);
                    let count = 'component count unavailable';
                    try {
                        const components = JSON.parse(readFileSync(file, 'utf8')).components;
                        if (Array.isArray(components)) count = `${components.length} components`;
                    } catch (error) {
                        annotation('warning', `Unable to read SBOM summary: ${error.message}`);
                    }
                    const message = `✅ ${image.name}: ${count} — ${basename(file)}`;
                    console.log(message);
                    lines.push(message);
                });
            }
        } catch (error) {
            lines.push(`❌ ${error.message}`);
            throw error;
        } finally {
            summary('Docker SBOM', lines);
        }
    },

    // Finish all image scans before reporting blocking vulnerabilities or tool failures.
    'docker-scan': () => {
        const policy = config.security.trivy.docker;
        if (policy.enabled) scanTargets('Docker vulnerability scan', publishableImages().map(image =>
            ({ ...vulnerabilityTarget('image', imageReference(image), report(`trivy-docker-${image.name}.sarif`), policy),
                ignoreFile: resolve(transfer, 'docker/trivyignore.txt') })
        ));
    },

    // Export one archive to preserve shared layers and avoid an uncompressed TAR on disk.
    'docker-export': () => {
        exportTrivyIgnore();
        const images = publishableImages().map(image => ({
            name: image.name,
            local_ref: imageReference(image),
            image_id: imageId(imageReference(image))
        }));
        writeFileSync(resolve(transfer, 'manifest.json'), JSON.stringify({ version, images }, null, 2));
        if (images.length) {
            const archive = resolve(transfer, 'docker-images.tar.gz');
            operation(`Export ${images.length} Docker image(s)`, () => run('bash', ['-o', 'pipefail', '-c', 'docker save "$@" | gzip -1 > "$ARCHIVE"', 'export', ...images.map(i => i.local_ref)], { env: { ...env, ARCHIVE: archive } }));
            const message = `${images.length} image(s) exported — ${(statSync(archive).size / 1048576).toFixed(1)} MiB compressed`;
            console.log(message);
            summary('Docker export', [message, ...images.map(image => image.local_ref)]);
        } else {
            console.log('⏭️ No publishable images to export');
        }
    },
    'docker-import': () => {
        const archive = resolve(transfer, 'docker/docker-images.tar.gz');
        if (publishableImages().length) {
            operation('Import Docker archive', () => run('docker', ['load', '--input', archive]));
        }
        verifyDockerImages();
        if (existsSync(archive)) run('rm', ['-f', archive]);
        summary('Docker import', publishableImages().map(image => `✅ ${imageReference(image)} — identity verified`));
    },
    'helm-build': () => {
        exportTrivyIgnore();
        const lines = [];
        try {
            for (const chart of config.helm.charts) {
                operation(`Package and render Helm chart ${chart.name}`, () => {
                    const path = pathInWorkspace(chart.path);
                    const dest = resolve(transfer, chart.name);
                    mkdirSync(dest, { recursive: true });
                    run('helm', ['package', path, '--destination', dest]);
                    // Verify that the actual packaged chart can be rendered with its default values.
                    const file = chartArchive(dest);
                    capture('helm', ['template', chart.name, file]);
                    const message = `✅ ${chart.name}: ${basename(file)} — default values rendered successfully`;
                    console.log(message);
                    lines.push(message);
                });
            }
        } catch (error) {
            lines.push(`❌ ${error.message}`);
            throw error;
        } finally {
            summary('Helm build', lines);
        }
    },

    'helm-lint': () => {
        const lines = [];
        try {
            for (const chart of config.helm.charts) {
                operation(`Lint Helm chart ${chart.name}`, () => run('helm', ['lint', chartArchive(resolve(transfer, 'helm', chart.name))]));
                lines.push(`✅ ${chart.name}: lint passed`);
            }
        } catch (error) {
            lines.push(`❌ ${error.message}`);
            throw error;
        } finally {
            summary('Helm lint', lines);
        }
    },
    'helm-scan': () => {
        const policy = config.security.trivy.helm;
        if (policy.enabled) scanTargets('Helm misconfiguration scan', config.helm.charts.map(chart => ({
            target: chart.name,
            file: report(`trivy-helm-${chart.name}.sarif`),
            args: ['config', '--severity', policy.severity, '--timeout', policy.timeout, resolve(transfer, 'helm', chart.name)],
            blocking: policy.fail_on_misconfiguration,
            ignoreFile: resolve(transfer, 'helm/trivyignore.txt')
        })));
    },

    // Verify every imported image before publishing any of them.
    'publish-docker': () => {
        verifyDockerImages();
        const expected = publishableImages();
        publishItems('Docker publication', expected, image => `${env.ECR_URL}/${image.name}:${version}`, image => {
            const remote = `${env.ECR_URL}/${image.name}:${version}`;
            run('docker', ['tag', imageReference(image), remote]);
            run('docker', ['push', remote]);
        });
    },
    'publish-helm': () => {
        const files = config.helm.charts.filter(c => c.publish).map(chart => {
            const dir = resolve(transfer, 'helm', chart.name);
            return chartArchive(dir);
        });
        publishItems('Helm publication', files, file => basename(file), file => run('helm', ['push', file, `oci://${env.ECR_URL}`]));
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
        console.log(`✅ GitHub release ${version} created or updated (${files.length} report asset(s))`);
        summary('GitHub release', [`✅ ${version} — ${files.length} report asset(s)`]);
    }
};
if (!Object.hasOwn(commands, process.argv[2])) throw new Error('Unknown command');
try {
    commands[process.argv[2]]();
} catch (error) {
    annotation('error', `${process.argv[2]}: ${error.message}`);
    // Keep diagnostic stack information for unexpected runtime failures.
    if (!error.cause) console.error(error.stack);
    process.exitCode = 1;
}
