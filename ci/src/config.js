import { realpathSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';

/** Resolve a configuration file inside the checked-out project, including symlinks. */
export function resolveConfigFile(file, workspace) {
    if (!file?.trim()) {
        throw new Error('config_file is required');
    }

    const root = realpathSync(workspace);
    const path = realpathSync(resolve(root, file));
    const location = relative(root, path);

    if (location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
        throw new Error('config_file must be inside the project workspace');
    }
    if (!statSync(path).isFile()) {
        throw new Error('config_file must be a file');
    }
    return path;
}

/** Merge nested objects; replace arrays and scalar values, including explicit false. */
export function merge(base, override) {
    if (override === undefined) {
        return structuredClone(base);
    }
    if (override === null || typeof override !== 'object' || Array.isArray(override)) {
        return structuredClone(override);
    }

    const result = Object.create(null);
    for (const [key, value] of Object.entries(base ?? {})) {
        result[key] = structuredClone(value);
    }
    for (const [key, value] of Object.entries(override)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) {
            throw new Error(`Forbidden key: ${key}`);
        }
        result[key] = merge(result[key], value);
    }
    return result;
}

/** Match branch families exactly; similarly named feature branches must not publish. */
export function branchRules(branch, refType = 'branch') {
    const matches = name => refType === 'branch' && (branch === name || branch.startsWith(`${name}/`));
    const develop = matches('develop');
    const release = matches('main') || matches('release');

    return { develop, release, publish: develop || release };
}

/** Evidence uses exact, case-sensitive branch names, independently of release publication. */
export function evidenceEnabled(config, branch, refType) {
    return refType === 'branch' && config.release?.evidence?.enabled === true &&
        config.release.evidence.branches.includes(branch);
}

/** Metrics export is opt-in and limited to exact, case-sensitive branch names. */
export function influxdbEnabled(config, branch, refType) {
    return refType === 'branch' && config?.metrics?.influxdb?.enabled === true &&
        config.metrics.influxdb.branches?.includes(branch) === true;
}

/** Collect reporting data independently of publication or scanner enforcement. */
export function collectMetricsEnabled(config, branch, refType) {
    return config.badges.enabled === true || evidenceEnabled(config, branch, refType) ||
        influxdbEnabled(config, branch, refType);
}

/** Apply per-image and per-chart defaults without changing declaration order. */
export function normalize(config) {
    const result = structuredClone(config);
    for (const [section, list] of [['docker', 'images'], ['helm', 'charts']]) {
        result[section][list] = result[section][list].map(item => merge(result[section].defaults, item));
        const names = result[section][list].map(item => item.name);
        if (new Set(names).size !== names.length) {
            throw new Error(`Duplicate ${section} name`);
        }
    }
    return result;
}
