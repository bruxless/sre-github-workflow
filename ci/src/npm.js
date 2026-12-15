import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { gitRevision, writeMetadata } from './metadata.js';

export function buildVersion(version, develop, buildNumber) {
    const result = develop ? `${version}-${buildNumber}` : version;
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(result) || result.length > 128) {
        throw new Error(`Unsupported package version for Docker and Helm: ${result}`);
    }
    return result;
}

function main() {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    const env = process.env;
    const command = process.argv[2];
    if (command === 'version') {
        const version = buildVersion(pkg.version, env.DEVELOP === 'true', env.BUILD_NUMBER);
        if (version !== pkg.version) execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], { stdio: 'inherit' });
        const required = ['build', 'test:unit', 'test:integration', 'lint', 'cyclonedx'];
        for (const script of required) if (typeof pkg.scripts?.[script] !== 'string' || !pkg.scripts[script].trim()) throw new Error(`Missing npm script: ${script}`);
        console.log(`Resolved project version: ${version}`);
        writeFileSync(env.GITHUB_OUTPUT, `project_version=${version}\n`, { flag: 'a' });
    } else if (command === 'metadata') {
        if (pkg.version !== env.PROJECT_VERSION) throw new Error('Unexpected package version');
        writeMetadata(process.argv[3], 'npm', { artifactId: pkg.name, name: pkg.name, version: pkg.version, description: pkg.description || '' }, gitRevision());
    } else throw new Error('Unknown npm command');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
