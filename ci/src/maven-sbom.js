import { readFileSync, lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Reject missing, stale or obviously incomplete aggregate CycloneDX inputs. */
export function validateMavenSbom(file, version) {
    if (!version) throw new Error('Missing build version for Maven SBOM validation');
    let sbom;
    try {
        if (!lstatSync(file).isFile()) throw new Error('Expected a regular file');
        sbom = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(`Cannot read CycloneDX JSON SBOM at ${file}: ${error.message}`, { cause: error });
    }

    if (sbom?.bomFormat !== 'CycloneDX' || typeof sbom.specVersion !== 'string') {
        throw new Error('Expected a CycloneDX JSON SBOM');
    }
    if (sbom.metadata?.component?.version !== version) {
        throw new Error('CycloneDX SBOM project version does not match the current build');
    }
    if (!Array.isArray(sbom.components) || !Array.isArray(sbom.dependencies)) {
        throw new Error('CycloneDX SBOM has no components or dependency graph');
    }

    // Maven-generated components need versioned package URLs for vulnerability matching.
    const mavenPurl = /^pkg:maven\/[^/]+\/[^@]+@[^?#]+/;
    const all = [];
    function collect(components) {
        for (const component of components) {
            if (!component || typeof component !== 'object') throw new Error('Invalid CycloneDX component');
            all.push(component);
            if (Array.isArray(component.components)) collect(component.components);
        }
    }
    collect(sbom.components);
    const maven = all.filter(component => typeof component.purl === 'string' && mavenPurl.test(component.purl));
    if (!maven.length) throw new Error('CycloneDX SBOM has no versioned Maven components');
    if (all.some(component => ['library', 'framework'].includes(component.type) &&
        (typeof component.purl !== 'string' || !mavenPurl.test(component.purl) || typeof component.version !== 'string' || !component.version.trim()))) {
        throw new Error('CycloneDX Maven library component has missing or invalid package coordinates');
    }
    return maven.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [, , file, version] = process.argv;
    try {
        console.log(`✅ CycloneDX SBOM validated: ${validateMavenSbom(file, version)} Maven components`);
    } catch (error) {
        console.error(`::error::${error.message}`);
        process.exitCode = 1;
    }
}
