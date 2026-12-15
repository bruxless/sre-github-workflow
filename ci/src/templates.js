import { readFileSync, writeFileSync, readdirSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitRevision, readMetadata } from './metadata.js';

// Resolve paths inside the project, including existing parent directories.
function workspacePath(root, path) {
    const result = resolve(root, path);
    const rel = relative(root, result);
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw new Error(`Invalid workspace path: ${path}`);
    let current = root;
    for (const part of rel.split('/')) {
        current = resolve(current, part);
        try {
            if (lstatSync(current).isSymbolicLink()) throw new Error(`Symbolic link not allowed: ${current}`);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    return result;
}

export function renderTemplates(root, source, destination, metadata) {
    root = realpathSync(root);
    const src = workspacePath(root, source);
    const dest = workspacePath(root, destination);
    if (src === dest || dest.startsWith(`${src}/`) || src.startsWith(`${dest}/`)) throw new Error('Overlapping template directories');
    const replacements = {
        artifactId: metadata.artifactId || metadata.name,
        name: metadata.name,
        version: metadata.version,
        description: metadata.description || ''
    };
    function copy(from, to) {
        const stat = lstatSync(from);
        if (stat.isSymbolicLink()) throw new Error(`Symbolic link not allowed: ${from}`);
        if (stat.isDirectory()) {
            mkdirSync(to, { recursive: true });
            for (const entry of readdirSync(from)) copy(resolve(from, entry), workspacePath(root, relative(root, resolve(to, entry))));
        } else if (stat.isFile()) {
            mkdirSync(dirname(to), { recursive: true });
            const bytes = readFileSync(from);
            const text = bytes.toString('utf8');
            const rendered = Buffer.from(text).equals(bytes) && !bytes.includes(0)
                ? Buffer.from(text.replace(/@project\.(artifactId|name|version|description)@/g, (_, key) => replacements[key])) : bytes;
            writeFileSync(to, rendered, { mode: stat.mode & 0o777 });
        } else throw new Error(`Unsupported template file: ${from}`);
    }
    copy(src, dest);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const target = process.argv[2];
    if (!['docker', 'helm'].includes(target)) throw new Error('Invalid template target');
    const config = JSON.parse(process.env.CI_CONFIG);
    const metadata = readMetadata(`${process.env.RUNNER_TEMP}/build/build-metadata.json`, config.builder, process.env.PROJECT_VERSION, gitRevision());
    const section = config[target];
    renderTemplates(process.cwd(), section.source, section.destination, metadata.project);
}
