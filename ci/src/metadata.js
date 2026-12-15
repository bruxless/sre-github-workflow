import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { clean } from './reporting.js';

/** Identify the actual checked-out revision, including pull request merge commits. */
export function gitRevision(workspace = process.cwd()) {
    return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: workspace, encoding: 'utf8' }).trim();
}

/** Validate the shared build contract before using a transferred artifact. */
export function validateMetadata(metadata, builder, version, gitSha) {
    if (!metadata || !/^[a-z][a-z0-9-]*$/.test(metadata.builder) || metadata.builder !== builder) throw new Error('Unexpected build metadata builder');
    if (typeof metadata.gitSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(metadata.gitSha) || metadata.gitSha !== gitSha) throw new Error('Unexpected build metadata Git revision');
    const project = metadata.project;
    if (!project || typeof project.artifactId !== 'string' || !project.artifactId.trim() || typeof project.name !== 'string' || !project.name.trim() || typeof project.description !== 'string') throw new Error('Invalid project metadata');
    if (typeof project.version !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(project.version) || project.version !== version) throw new Error('Unexpected build metadata version');
    return metadata;
}

export function writeMetadata(path, builder, project, gitSha) {
    const metadata = validateMetadata({ builder, gitSha, project }, builder, project.version, gitSha);
    writeFileSync(path, `${JSON.stringify(metadata, null, 2)}\n`);
}

export function readMetadata(path, builder, version, gitSha) {
    return validateMetadata(JSON.parse(readFileSync(path, 'utf8')), builder, version, gitSha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [, , command, arg, path] = process.argv;
    const env = process.env;
    if (command === 'verify') {
        const metadata = readMetadata(arg, JSON.parse(env.CI_CONFIG).builder, env.PROJECT_VERSION, gitRevision());
        console.log(`✅ Build metadata verified: ${clean(metadata.project.artifactId)} ${metadata.project.version} (${metadata.builder}, ${metadata.gitSha})`);
    }
    else if (command === 'write') writeMetadata(path, arg, { artifactId: env.PROJECT_ARTIFACT_ID, name: env.PROJECT_NAME, version: env.PROJECT_VERSION, description: env.PROJECT_DESCRIPTION || '' }, gitRevision());
    else throw new Error('Unknown metadata command');
}
