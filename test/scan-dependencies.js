import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { scanTargets } from '../ci/src/trivy.js';
import { validateSbomInventory } from '../ci/src/sbom.js';

// Scan separate inventories for the runtime, JS test tools and isolated Python tools.
const directory = resolve('target/quality');
mkdirSync(directory, { recursive: true });
const severity = process.env.CI_TRIVY_SEVERITY || 'HIGH,CRITICAL';
if (!/^(UNKNOWN|LOW|MEDIUM|HIGH|CRITICAL)(,(UNKNOWN|LOW|MEDIUM|HIGH|CRITICAL))*$/.test(severity)) {
    throw new Error('Invalid CI_TRIVY_SEVERITY');
}
if (process.env.CI_TRIVY_BLOCK && !['true', 'false'].includes(process.env.CI_TRIVY_BLOCK)) {
    throw new Error('Invalid CI_TRIVY_BLOCK');
}
scanTargets('Framework dependency scan', ['runtime', 'test', 'python'].map(name => {
    const input = resolve(directory, `bom-${name}.json`);
    return {
        target: name,
        file: resolve(directory, `trivy-${name}.sarif`),
        args: ['sbom', '--scanners', 'vuln', '--severity', severity, '--timeout', '7m', '--pkg-types', 'library', input],
        blocking: process.env.CI_TRIVY_BLOCK === 'true',
        validate: () => validateSbomInventory(input)
    };
}));
