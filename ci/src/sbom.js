import { readFileSync, lstatSync } from 'node:fs';

/** Verify a freshly generated CycloneDX inventory before it is scanned. */
function readSbom(file) {
    if (!lstatSync(file).isFile()) throw new Error('Expected a regular SBOM file');
    const bom = JSON.parse(readFileSync(file, 'utf8'));
    if (bom.bomFormat !== 'CycloneDX' || typeof bom.specVersion !== 'string' ||
        !Array.isArray(bom.components) || !bom.components.length) {
        throw new Error('Expected a non-empty CycloneDX JSON SBOM');
    }
    return bom;
}

export function validateNpmSbom(file, version) {
    const bom = readSbom(file);
    if (!version || bom.metadata?.component?.version !== version) {
        throw new Error('npm SBOM project version does not match the current build');
    }
    if (!Array.isArray(bom.dependencies)) throw new Error('npm SBOM has no dependency graph');
    if (bom.components.some(component => component.components?.length)) {
        throw new Error('npm SBOM has nested components; generate with --flatten-components');
    }
    if (bom.components.some(component => ['library', 'framework'].includes(component.type) &&
        (!component.purl?.startsWith('pkg:npm/') || !component.version))) {
        throw new Error('npm SBOM has a library without versioned npm coordinates');
    }
    if (!bom.components.some(component => component.purl?.startsWith('pkg:npm/'))) {
        throw new Error('npm SBOM contains no npm packages');
    }
    return bom.components.length;
}

export function validateSbomInventory(file) {
    return readSbom(file).components.length;
}
