import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { merge, normalize } from './config.js';

// Supported builders and their distribution strategy.
export const builderRegistry = Object.freeze({
    maven: Object.freeze({ label: 'Maven', preparation: 'maven' }),
    npm: Object.freeze({ label: 'NPM', preparation: 'templates' })
});

// Register supported builders explicitly; never resolve a user-supplied path.
const root = new URL('../', import.meta.url);

export function builderConfiguration(builder, override) {
    if (!Object.hasOwn(builderRegistry, builder)) throw new Error(`Unsupported builder: ${builder}`);
    const require = createRequire(import.meta.url);
    const { parse } = require('yaml');
    const Ajv = require('ajv');
    const read = path => readFileSync(fileURLToPath(new URL(path, root)), 'utf8');
    const schema = JSON.parse(read('schemas/ci-config.schema.json'));
    schema.properties[builder] = JSON.parse(read(`builders/${builder}/schema.json`));
    schema.required.push(builder);
    const project = structuredClone(override);
    if (Object.hasOwn(project, 'builder') || Object.hasOwn(project, 'preparation')) {
        throw new Error('Builder and preparation are controlled by the calling workflow');
    }
    const defaults = merge(parse(read('config/defaults.yaml')), parse(read(`builders/${builder}/defaults.yaml`)));
    const effective = merge(defaults, project);
    effective.builder = builder;
    effective.preparation = { mode: builderRegistry[builder].preparation };
    const validate = new Ajv({ allErrors: true }).compile(schema);
    const config = normalize(effective);
    if (!validate(config)) {
        const errors = validate.errors.map(error => {
            const path = error.instancePath || '/';
            const property = error.params.additionalProperty ?? error.params.missingProperty;
            return `${path}: ${error.message}${property ? ` (${property})` : ''}`;
        });
        throw new Error(`Invalid CI configuration:\n${errors.join('\n')}`);
    }
    // Resolve runner inheritance only after strict schema validation.
    for (const key of Object.keys(config.runners)) {
        config.runners[key] ??= structuredClone(config.runners.default);
    }
    return config;
}
