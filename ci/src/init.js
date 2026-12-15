import { readFileSync, appendFileSync } from 'node:fs';
import { parse } from 'yaml';
import { branchRules, resolveConfigFile } from './config.js';
import { builderConfiguration } from './builders.js';

function readYaml(path) {
    return parse(readFileSync(path, 'utf8'));
}

// Validate the effective configuration after applying project and item defaults.
const projectFile = resolveConfigFile(process.env.CONFIG_FILE, process.env.GITHUB_WORKSPACE);
const override = readYaml(projectFile);
if (!override || typeof override !== 'object' || Array.isArray(override)) {
    throw new Error('Expected configuration object');
}

const config = builderConfiguration(process.env.CI_BUILDER, override);

// Downstream jobs consume the same configuration and branch decisions.
const rules = branchRules(process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE);
const outputs = {
    config: JSON.stringify(config),
    docker_enabled: config.docker.images.length > 0,
    helm_enabled: config.helm.charts.length > 0,
    publish_enabled: rules.publish,
    release_enabled: rules.release,
    develop: rules.develop,
    build_number: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_NUMBER}`
};

for (const [key, value] of Object.entries(outputs)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `## Effective security policy\n\n\`\`\`json\n${JSON.stringify(config.security, null, 2)}\n\`\`\`\n`
);
