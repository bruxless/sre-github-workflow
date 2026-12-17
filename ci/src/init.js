import { readFileSync, appendFileSync } from 'node:fs';
import { parse } from 'yaml';
import { branchRules, collectMetricsEnabled, evidenceEnabled, influxdbEnabled, resolveConfigFile } from './config.js';
import { builderConfiguration } from './builders.js';
import { annotation, clean } from './reporting.js';

function readYaml(path) {
    return parse(readFileSync(path, 'utf8'));
}

// Validate the effective configuration after applying project and item defaults.
let config;
try {
    const projectFile = resolveConfigFile(process.env.CONFIG_FILE, process.env.GITHUB_WORKSPACE);
    const override = readYaml(projectFile);
    if (!override || typeof override !== 'object' || Array.isArray(override)) {
        throw new Error('Expected configuration object');
    }
    config = builderConfiguration(process.env.CI_BUILDER, override);
} catch (error) {
    annotation('error', `Configuration ${process.env.CONFIG_FILE}: ${error.message}`);
    process.exit(1);
}

// Downstream jobs consume the same configuration and branch decisions.
const rules = branchRules(process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE);
const outputs = {
    config: JSON.stringify(config),
    docker_enabled: config.docker.images.length > 0,
    helm_enabled: config.helm.charts.length > 0,
    publish_enabled: rules.publish,
    release_enabled: rules.release,
    evidence_enabled: evidenceEnabled(config, process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE),
    collect_metrics: collectMetricsEnabled(config, process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE),
    develop: rules.develop,
    build_number: `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_NUMBER}`
};

for (const [key, value] of Object.entries(outputs)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

const enabled = value => value ? 'Enabled' : 'Disabled';
const { sonar, trivy, hadolint, sbom } = config.security;
const policy = (scan, key) => !scan.enabled ? 'Disabled' : `${scan.severity}; ${scan[key] ? 'blocking' : 'informative'}; ${scan.timeout}${'ignore_unfixed' in scan ? `; ignore unfixed: ${scan.ignore_unfixed}` : ''}`;
const cell = value => clean(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;');
const table = (title, rows) => `## ${title}\n\n| Setting | Value |\n| --- | --- |\n${rows.map(([key, value]) => `| ${cell(key)} | ${cell(value)} |`).join('\n')}\n\n`;
const overview = [
    ['Repository', process.env.GITHUB_REPOSITORY],
    ['Builder', config.builder],
    ['Branch', process.env.GITHUB_REF_NAME],
    ['Build', outputs.build_number],
    ['Configuration', process.env.CONFIG_FILE],
    ['Docker images', `${config.docker.images.length} (${config.docker.images.filter(image => image.publish).length} publishable)`],
    ['Helm charts', `${config.helm.charts.length} (${config.helm.charts.filter(chart => chart.publish).length} publishable)`],
    ['Publication', enabled(rules.publish)],
    ['GitHub release', enabled(rules.release)],
    ['Release evidence', enabled(outputs.evidence_enabled)],
    ['CI metrics collection', enabled(outputs.collect_metrics)],
    ['Grafana metrics export (this branch)', enabled(influxdbEnabled(config, process.env.GITHUB_REF_NAME, process.env.GITHUB_REF_TYPE))]
];
const security = [
    ['SonarCloud', enabled(sonar.enabled)],
    ['Quality gate (this branch)', enabled(sonar.enabled && sonar.quality_gate && rules.publish)],
    ['Quality gate timeout', sonar.timeout],
    ['Hadolint', hadolint.enabled ? `Enabled; threshold: ${hadolint.failure_threshold}` : 'Disabled'],
    ['Trivy build', policy(trivy.build, 'fail_on_vulnerability')],
    ['Trivy Docker', policy(trivy.docker, 'fail_on_vulnerability')],
    ['Trivy Helm', policy(trivy.helm, 'fail_on_misconfiguration')],
    ['Build SBOM', enabled(sbom.build.enabled)],
    ['Docker SBOM', enabled(sbom.docker.enabled)]
];
for (const [key, value] of [...overview, ...security]) console.log(`${key}: ${clean(value)}`);
appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    table('CI configuration', overview) +
    table('Runners', Object.entries(config.runners).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : value])) +
    table('Security policy', security));
