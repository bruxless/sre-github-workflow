import { annotation, clean, lintLines, operation, reportLint, summary } from './reporting.js';
import { scanTargets } from './trivy.js';
import { evidenceEnabled } from './config.js';
import { validateMavenSbom } from './maven-sbom.js';
import { compareBuildScans } from './trivy-comparison.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, copyFileSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, realpathSync, appendFileSync } from 'node:fs';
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

function sha256(file) {
    return capture('sha256sum', [file]).split(/\s+/)[0];
}

// A publication record links the locally verified image, its SBOM and the actual
// registry digest returned by push. Never resolve a potentially mutable tag later.
const publicationDirectory = resolve(reports, 'publication');
const publicationFile = resolve(publicationDirectory, 'publication.json');
function savePublication(record) {
    mkdirSync(publicationDirectory, { recursive: true });
    writeFileSync(publicationFile, JSON.stringify(record, null, 2) + '\n');
}
function readPublication() {
    return JSON.parse(readFileSync(publicationFile, 'utf8'));
}
function pushWithDigest(command, args) {
    const log = resolve(env.RUNNER_TEMP, 'ci-push.log');
    run('bash', ['-o', 'pipefail', '-c', '"$@" 2>&1 | tee "$PUSH_LOG"', 'push', command, ...args], { env: { ...env, PUSH_LOG: log } });
    const output = readFileSync(log, 'utf8');
    const digest = [...output.matchAll(/\bdigest:\s*(sha256:[0-9a-f]{64})\b/gi)].at(-1)?.[1]?.toLowerCase();
    if (!digest) throw new Error('Push completed but no registry digest was reported; an artifact may already have been published');
    return { digest, output };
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
    return manifest.images;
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
    'registry-config': () => {
        const docker = publishableImages().length > 0;
        const helm = config.helm.charts.some(chart => chart.publish);
        appendFileSync(env.GITHUB_OUTPUT, `docker=${docker}\nhelm=${helm}\n`);
        if (!docker && !helm) {
            console.log('⏭️ No registry artifacts requested; AWS credentials are not required.');
            return;
        }
        const missing = ['ECR_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'].filter(key => !env[key]?.trim());
        if (missing.length) throw new Error(`Missing registry configuration: ${missing.join(', ')}`);
        if (docker && env.COSIGN_KMS_KEY && !env.COSIGN_KMS_KEY.startsWith('awskms://')) throw new Error('cosign_kms_key must be an AWS KMS URI');
        const metadata = JSON.parse(readFileSync(resolve(transfer, 'reports/build-metadata/build-metadata.json'), 'utf8'));
        savePublication({ version, gitSha: metadata.gitSha, repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, images: [], charts: [] });
        console.log(`Registry configured: ${clean(env.ECR_URL)} (Docker: ${docker}, Helm: ${helm})`);
    },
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
        if (!policy.enabled) return;
        scanTargets('Build vulnerability scan', [
            vulnerabilityTarget('fs', '.', report('trivy-build.sarif'), policy, process.argv.slice(3))
        ]);
    },
    // Temporary Maven experiment on v2-trivy; remove after selecting the scan method.
    'compare-maven-scans': () => {
        const policy = config.security.trivy.build;
        if (!policy.enabled) return;
        const sbom = resolve(env.RUNNER_TEMP, 'build/maven-bom.json');
        const baseline = vulnerabilityTarget('fs', '.', report('trivy-build.sarif'), policy);
        const sbomTarget = vulnerabilityTarget('sbom', sbom, report('trivy-build-sbom.sarif'), policy);
        sbomTarget.validate = () => validateMavenSbom(sbom, version);
        const offline = vulnerabilityTarget('fs', '.', report('trivy-build-offline.sarif'), policy, ['--offline-scan']);
        compareBuildScans([
            { mode: 'fs', ...baseline, jsonFile: report('trivy-build-fs.json') },
            { mode: 'sbom', ...sbomTarget, jsonFile: report('trivy-build-sbom.json') },
            { mode: 'offline', ...offline, jsonFile: report('trivy-build-offline.json') }
        ], report('trivy-comparison.json'));
    },
    'compare-npm-scans': () => {
        const policy = config.security.trivy.build;
        if (!policy.enabled) return;
        const sbom = resolve('target/bom.json');
        const baseline = vulnerabilityTarget('fs', '.', report('trivy-build.sarif'), policy,
            ['--skip-dirs', 'node_modules', '--skip-dirs', 'dist', '--skip-dirs', 'target']);
        const candidate = vulnerabilityTarget('sbom', sbom, report('trivy-build-sbom.sarif'), policy);
        candidate.validate = () => {
            if (!config.security.sbom.build.enabled) throw new Error('npm SBOM generation is disabled');
            const bom = JSON.parse(readFileSync(sbom, 'utf8'));
            if (bom.bomFormat !== 'CycloneDX' || !bom.components?.length || !Array.isArray(bom.dependencies)) {
                throw new Error('Expected npm CycloneDX JSON with components and dependency graph');
            }
            if (bom.metadata?.component?.version !== version) throw new Error('npm SBOM project version does not match the current build');
        };
        compareBuildScans([
            { mode: 'fs', ...baseline, jsonFile: report('trivy-build-fs.json') },
            { mode: 'sbom', ...candidate, jsonFile: report('trivy-build-sbom.json') }
        ], report('trivy-comparison.json'), { label: 'npm' });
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
        const identities = [];
        try {
            for (const image of publishableImages()) {
                const file = report(`docker-sbom-${image.name}.json`);
                operation(`Generate SBOM for ${imageReference(image)}`, () => {
                    const id = imageId(imageReference(image));
                    run('syft', [`docker:${imageReference(image)}`, '-o', `cyclonedx-json=${file}`]);
                    if (imageId(imageReference(image)) !== id) throw new Error(`Image changed during SBOM generation: ${image.name}`);
                    identities.push({ name: image.name, image_id: id, file: basename(file), sha256: sha256(file) });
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
            writeFileSync(report('docker-sbom-identities.json'), JSON.stringify({ version, images: identities }, null, 2) + '\n');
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

    // Temporary Docker experiment: retain Syft publication evidence and the existing image policy.
    'compare-docker-scans': () => {
        const policy = config.security.trivy.docker;
        if (!policy.enabled) return;
        const images = publishableImages();
        const dir = resolve(env.RUNNER_TEMP, 'trivy-docker-comparison');
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const ignoreFile = resolve(transfer, 'docker/trivyignore.txt');
        const baselines = images.map(image => ({
            mode: 'image',
            ...vulnerabilityTarget('image', imageReference(image), report(`trivy-docker-${image.name}.sarif`), policy),
            ignoreFile, jsonFile: resolve(dir, `${image.name}-image.json`)
        }));
        // Report all reference results together, exactly once, for existing CI metrics.
        const outcomes = scanTargets('Docker vulnerability scan', baselines);
        for (const [index, image] of images.entries()) {
            const reference = imageReference(image);
            const syft = report(`docker-sbom-${image.name}.json`);
            if (config.security.sbom.docker.enabled && existsSync(syft)) copyFileSync(syft, resolve(dir, `${image.name}-syft-sbom.cdx.json`));
            const sbom = resolve(dir, `${image.name}-trivy-sbom.cdx.json`);
            const candidate = {
                mode: 'sbom',
                target: sbom,
                file: resolve(dir, `${image.name}-sbom.sarif`),
                jsonFile: resolve(dir, `${image.name}-sbom.json`),
                ignoreFile,
                blocking: policy.fail_on_vulnerability,
                args: ['sbom', '--scanners', 'vuln', '--severity', policy.severity, '--timeout', policy.timeout,
                    '--pkg-types', 'os,library', ...(policy.ignore_unfixed ? ['--ignore-unfixed'] : []), sbom],
                prepare: () => {
                    rmSync(sbom, { force: true });
                    const id = imageId(reference);
                    run('trivy', ['image', '--image-src', 'docker', '--format', 'cyclonedx',
                        '--pkg-types', 'os,library', '--timeout', policy.timeout, '--output', sbom, reference]);
                    if (imageId(reference) !== id) throw new Error(`Image changed during SBOM generation: ${image.name}`);
                    const bom = JSON.parse(readFileSync(sbom, 'utf8'));
                    if (bom.bomFormat !== 'CycloneDX' || !bom.components?.length) throw new Error('Invalid image CycloneDX SBOM');
                }
            };
            compareBuildScans([baselines[index], candidate], resolve(dir, `${image.name}-comparison.json`),
                { label: `Docker: ${image.name}`, referenceOutcome: outcomes[index] });
        }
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
        const identities = verifyDockerImages();
        const expected = publishableImages();
        const record = readPublication();
        const quality = resolve(env.RUNNER_TEMP, 'docker-quality');
        const sboms = config.security.sbom.docker.enabled
            ? JSON.parse(readFileSync(resolve(quality, 'docker-sbom-identities.json'), 'utf8')) : null;
        if (sboms && (sboms.version !== version || sboms.images.length !== expected.length)) throw new Error('Unexpected Docker SBOM manifest');
        // Validate every SBOM association before the first push.
        const entries = expected.map(image => {
            const identity = identities.find(item => item.name === image.name);
            const sbom = sboms?.images.find(item => item.name === image.name);
            if (sboms && (!sbom || sbom.image_id !== identity.image_id || sbom.file !== `docker-sbom-${image.name}.json` || sbom.sha256 !== sha256(resolve(quality, sbom.file)))) {
                throw new Error(`SBOM identity/checksum mismatch: ${image.name}`);
            }
            return { image, identity, sbom };
        });
        publishItems('Docker publication', entries, ({ image }) => `${env.ECR_URL}/${image.name}:${version}`, ({ image, identity, sbom }) => {
            const repository = `${env.ECR_URL}/${image.name}`;
            const remote = `${repository}:${version}`;
            run('docker', ['tag', imageReference(image), remote]);
            const { digest } = pushWithDigest('docker', ['push', remote]);
            record.images.push({ name: image.name, repository, tag: remote, digest, image_id: identity.image_id,
                sbom: sbom ? { file: sbom.file, sha256: sbom.sha256 } : null, signature: env.COSIGN_KMS_KEY ? 'not attempted' : 'not requested' });
            savePublication(record);
            console.log(`✅ Registry digest: ${repository}@${digest}`);
        });
    },
    'sign-docker': () => {
        const record = readPublication();
        for (const image of record.images) {
            const subject = `${image.repository}@${image.digest}`;
            image.signature = 'not confirmed';
            savePublication(record);
            operation(`Sign ${subject}`, () => run('cosign', ['sign', '--yes', '--key', env.COSIGN_KMS_KEY, '--use-signing-config=false', '--tlog-upload=false', subject]));
            image.signature = 'signed';
            savePublication(record);
        }
    },
    'publish-helm': () => {
        const record = readPublication();
        const files = config.helm.charts.filter(c => c.publish).map(chart => ({ chart, file: chartArchive(resolve(transfer, 'helm', chart.name)) }));
        publishItems('Helm publication', files, ({ file }) => basename(file), ({ chart, file }) => {
            const checksum = sha256(file);
            const { digest, output } = pushWithDigest('helm', ['push', file, `oci://${env.ECR_URL}`]);
            const tag = output.match(/^Pushed:\s*([^\s]+)\s*$/m)?.[1];
            if (!tag?.startsWith(`${env.ECR_URL}/`) || !tag.slice(env.ECR_URL.length + 1).includes(':')) throw new Error(`Cannot identify published Helm reference for ${chart.name}; chart may already be published`);
            const repository = tag.slice(0, tag.lastIndexOf(':'));
            record.charts.push({ name: chart.name, repository, tag, digest, file: basename(file), sha256: checksum });
            savePublication(record);
            console.log(`✅ Registry digest: ${repository}@${digest}`);
        });
    },
    'publication-checksums': () => {
        if (!existsSync(publicationFile)) return;
        const record = readPublication();
        const subjects = [...record.images, ...record.charts];
        if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `publication_metrics=${JSON.stringify(record)}\n`);
        const lines = subjects.map(item => `${item.digest.slice(7)}  ${item.repository}`);
        // Also bind the publication record (including SBOM hashes) to the attestation.
        lines.push(`${sha256(publicationFile)}  publication.json`);
        writeFileSync(resolve(publicationDirectory, 'subjects.sha256'), lines.join('\n') + '\n');
        summary('Publication provenance', subjects.map(item => `${item.repository}@${item.digest}`));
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
        if (evidenceEnabled(config, env.GITHUB_REF_NAME, env.GITHUB_REF_TYPE)) {
            const archive = env.RELEASE_EVIDENCE_ARCHIVE;
            if (!archive || !existsSync(archive) || !statSync(archive).isFile()) throw new Error('Release evidence archive missing');
            files.push(archive);
            // Do not attach evidence to a tag that points at another commit.
            const tag = spawnSync('git', ['rev-parse', '--verify', `refs/tags/${version}^{commit}`], { encoding: 'utf8' });
            if (tag.status === 0 && tag.stdout.trim() !== env.GITHUB_SHA) throw new Error('Release tag does not match the evidence commit');
        }
        const names = files.map(f => basename(f));
        if (new Set(names).size !== names.length) throw new Error('Duplicate release asset names');
        const existing = spawnSync('gh', ['release', 'view', version], { stdio: 'ignore' });
        if (existing.status === 0) {
            if (evidenceEnabled(config, env.GITHUB_REF_NAME, env.GITHUB_REF_TYPE) && capture('git', ['rev-parse', '--verify', `refs/tags/${version}^{commit}`]) !== env.GITHUB_SHA) throw new Error('Existing release tag does not match the evidence commit');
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
