import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import Ajv from 'ajv';
import { merge, normalize } from './config.js';
import { builderRegistry } from './builder-registry.js';

// Register supported builders explicitly; never resolve a user-supplied path.
const root = new URL('../', import.meta.url);

export function builderConfiguration(builder, override) {
    if (!Object.hasOwn(builderRegistry, builder)) throw new Error(`Unsupported builder: ${builder}`);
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
    if (!validate(config)) throw new Error(JSON.stringify(validate.errors));
    return config;
}
