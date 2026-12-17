import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import { jobLabel } from '../../ci/src/slack.js';
import { builderRegistry } from '../../ci/src/builders.js';

// Reuse the production YAML parser rather than introducing another dependency.
const require = createRequire(new URL('../../ci/package.json', import.meta.url));
const { parse } = require('yaml');
const root = fileURLToPath(new URL('../..', import.meta.url));
const directory = resolve(root, '.github/workflows');
const workflows = Object.fromEntries(readdirSync(directory).filter(name => /\.ya?ml$/.test(name)).map(name => [name, parse(readFileSync(resolve(directory, name), 'utf8'), { uniqueKeys: true })]));
const ciEntryPoints = Object.entries(workflows).filter(([, workflow]) => Object.hasOwn(builderRegistry, workflow.jobs.initialize?.with?.builder));

function checkInterface(actual, declared, label) {
    for (const key of Object.keys(actual || {})) expect(declared || {}, `${label}: unknown ${key}`).toHaveProperty(key);
    for (const [key, spec] of Object.entries(declared || {})) {
        if (spec.required && !Object.hasOwn(spec, 'default')) expect(actual || {}, `${label}: missing ${key}`).toHaveProperty(key);
    }
}

describe('Workflow validation', () => {
    for (const [name, workflow] of Object.entries(workflows)) {
        it(`${name}: valid job graph and local references`, () => {
            expect(workflow.on).toBeDefined();
            expect(Object.keys(workflow.jobs).length).toBeGreaterThan(0);
            const jobs = workflow.jobs;
            function visit(id, ancestors = []) {
                expect(jobs[id], `${name}: unknown job ${id}`).toBeDefined();
                expect(ancestors, `${name}: cyclic dependency`).not.toContain(id);
                const needs = jobs[id].needs || [];
                for (const dep of Array.isArray(needs) ? needs : [needs]) visit(dep, [...ancestors, id]);
            }
            for (const [id, job] of Object.entries(jobs)) {
                visit(id);
                if (job.uses?.startsWith('$/')) {
                    const target = workflows[job.uses.split('/').at(-1)];
                    expect(target, `${name}/${id}: missing reusable workflow`).toBeDefined();
                    const call = target.on.workflow_call;
                    expect(call).toBeDefined();
                    checkInterface(job.with, call.inputs, `${name}/${id} inputs`);
                    if (job.secrets !== 'inherit') checkInterface(job.secrets, call.secrets, `${name}/${id} secrets`);
                } else if (!job.uses) {
                    expect(job['runs-on'], `${name}/${id}: missing runner`).toBeDefined();
                }
                for (const step of job.steps || []) {
                    if (step.uses?.startsWith('$/')) expect(existsSync(resolve(root, step.uses.slice(2), 'action.yml')), step.uses).toBe(true);
                }
            }
        });
    }
    it('enforces the configurable Sonar gate independently of scanner success and optional reporting', () => {
        for (const file of ['maven-quality.yml', 'npm-quality.yml']) {
            const job = workflows[file].jobs.run;
            const gate = job.steps.find(step => step.id === 'sonar_gate');
            expect(gate.if).toContain("inputs.publish_enabled == 'true'");
            expect(gate.env.SONAR_GATE_TIMEOUT).toContain('security.sonar.timeout');
            expect(gate.run).toContain('sonar-gate.js');
            expect(gate['continue-on-error']).toBeUndefined();
            expect(job.outputs.gate_status).toContain('steps.sonar_gate.outputs.quality-gate-status');
            expect(job.steps.find(step => step.id === 'badge_sonar').if).toContain('steps.sonar_gate.outputs.quality-gate-status');
        }
    });
    it('uses the single Initialize metrics decision for every reporting collector', () => {
        const init = workflows['initialize.yml'];
        expect(init.on.workflow_call.outputs.collect_metrics.value).toBe('${{ jobs.run.outputs.collect_metrics }}');
        expect(init.jobs.run.outputs.collect_metrics).toBe('${{ steps.init.outputs.collect_metrics }}');
        const collectors = [
            ['maven-build.yml', 'unit_metrics'], ['maven-build.yml', 'integration_metrics'],
            ['maven-build.yml', 'badge_tests'], ['npm-build.yml', 'badge_tests'],
            ['maven-quality.yml', 'badge_sonar'], ['npm-quality.yml', 'badge_sonar']
        ];
        for (const [file, id] of collectors) {
            const step = workflows[file].jobs.run.steps.find(step => step.id === id);
            expect(step.if).toContain("inputs.collect_metrics == 'true'");
            expect(step.if).not.toContain('metrics.influxdb');
        }
        for (const file of ['maven-quality.yml', 'npm-quality.yml', 'docker-quality.yml', 'helm-quality.yml']) {
            const step = workflows[file].jobs.run.steps.find(step => step.env?.CI_BADGE_METRICS);
            expect(step.env.CI_BADGE_METRICS).toBe("${{ inputs.collect_metrics == 'true' }}");
        }
        for (const [, workflow] of ciEntryPoints) {
            const builder = workflow.jobs.initialize.with.builder;
            for (const id of [`${builder}-build`, `${builder}-quality`, 'docker-quality', 'helm-quality']) {
                expect(workflow.jobs[id].with.collect_metrics).toBe('${{ needs.initialize.outputs.collect_metrics }}');
            }
            expect(workflow.jobs.publish.with.evidence_enabled).toBe('${{ needs.initialize.outputs.evidence_enabled }}');
        }
        const report = workflows['finalize.yml'].jobs.run.steps.find(step => step.run?.includes('/badges.js'));
        expect(report.if).toBe('${{ always() && inputs.badges_enabled }}');
    });
    it('preserves explicit integration overrides and falls back to Grafana variables', () => {
        for (const [, workflow] of ciEntryPoints) {
            const call = workflow.on.workflow_call;
            expect(call.inputs.project_name.required).toBe(false);
            expect(call.secrets.SLACK_BOT_TOKEN.required).toBe(false);
            expect(workflow.jobs.finalize.with.influxdb_url).toBe('${{ inputs.influxdb_url || vars.INFLUXDB_URL }}');
            expect(workflow.jobs.finalize.with.influxdb_instance_id).toBe('${{ inputs.influxdb_instance_id || vars.INFLUXDB_INSTANCE_ID }}');
        }
        for (const file of ['initialize.yml', 'finalize.yml']) {
            expect(workflows[file].on.workflow_call.secrets.SLACK_BOT_TOKEN.required).toBe(false);
        }
    });
    it('passes Slack retry identity to every potentially retried job before project work', () => {
        for (const [, workflow] of ciEntryPoints) {
            for (const [id, job] of Object.entries(workflow.jobs)) {
                if (id === 'initialize') continue;
                expect(job.with.slack_message_ts).toContain('needs.initialize.outputs.slack_message_ts');
                expect(job.with.slack_initialize_attempt).toContain('needs.initialize.outputs.slack_initialize_attempt');
                expect(job.secrets.SLACK_BOT_TOKEN).toBe('${{ secrets.SLACK_BOT_TOKEN }}');
                const target = workflows[job.uses.split('/').at(-1)];
                const first = target.jobs.run.steps[0];
                expect(first.uses).toBe('$/ci/actions/slack-retry');
                expect(first.if).toContain('github.run_attempt > 1');
                expect(first['continue-on-error']).toBe(true);
                expect(first.env.SLACK_TOKEN).toBe('${{ secrets.SLACK_BOT_TOKEN }}');
            }
        }
        const steps = workflows['initialize.yml'].jobs.run.steps;
        expect(steps.find(step => step.with?.name === 'ci-slack-notification' && step.uses.includes('upload-artifact')).with['retention-days']).toBe(30);
        expect(steps.find(step => step.with?.name === 'ci-slack-notification' && step.uses.includes('download-artifact')).if).toContain('github.run_attempt > 1');
    });
    it('names every step in the maintained workflows', () => {
        for (const [name, workflow] of Object.entries(workflows)) {
            if (name === 'js-qa-ci-default.yml') continue;
            for (const job of Object.values(workflow.jobs)) for (const step of job.steps || []) {
                expect(step.name, `${name}: ${step.uses || step.run}`).toBeTruthy();
            }
        }
    });
    it('rejects status functions in reusable workflow job inputs', () => {
        for (const [name, workflow] of Object.entries(workflows)) {
            for (const [id, job] of Object.entries(workflow.jobs)) {
                if (!job.uses) continue;
                for (const [key, value] of Object.entries(job.with || {})) {
                    if (typeof value !== 'string') continue;
                    for (const expression of value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
                        // Ignore quoted expression literals before checking function calls.
                        const code = expression[1].replace(/'(?:''|[^'])*'/g, '');
                        expect(code, `${name}/${id}: with.${key}`).not.toMatch(/\b(?:always|cancelled|failure|success)\s*\(/i);
                    }
                }
            }
        }
    });
    it('keeps common external action versions consistent', () => {
        const versions = new Map();
        for (const workflow of Object.values(workflows)) for (const job of Object.values(workflow.jobs)) for (const step of job.steps || []) {
            const match = step.uses?.match(/^([^/]+\/[^/@]+)(?:\/[^@]+)?@(.+)$/);
            if (!match) continue;
            const [, action, version] = match;
            if (versions.has(action)) expect(version, action).toBe(versions.get(action));
            versions.set(action, version);
        }
    });
    it('keeps the nine-job CI graph and Slack labels aligned', () => {
        expect(new Set(ciEntryPoints.map(([, workflow]) => workflow.jobs.initialize.with.builder))).toEqual(new Set(Object.keys(builderRegistry)));
        for (const [, workflow] of ciEntryPoints) {
            const jobs = workflow.jobs;
            const build = jobs.initialize.with.builder;
            expect(Object.keys(jobs)).toHaveLength(9);
            expect(jobs['docker-build'].needs).toContain(`${build}-quality`);
            expect(jobs['helm-build'].needs).toContain(`${build}-quality`);
            expect(jobs['docker-quality'].needs).toContain('docker-build');
            expect(jobs['helm-quality'].needs).toContain('helm-build');
            expect(jobs.publish.needs).toContain('docker-quality');
            expect(jobs.publish.needs).toContain('helm-quality');
            for (const [id, job] of Object.entries(jobs)) expect(job.name).toBe(jobLabel(id));
        }
    });
    it('validates local composite action interfaces and common versions', () => {
        const versions = new Map();
        const checked = new Set();
        function checkStep(step) {
            if (step.uses?.startsWith('$/')) {
                const file = resolve(root, step.uses.slice(2), 'action.yml');
                const action = parse(readFileSync(file, 'utf8'), { uniqueKeys: true });
                checkInterface(step.with, action.inputs, file);
                if (checked.has(file)) return;
                checked.add(file);
                expect(action.runs.using).toBe('composite');
                for (const child of action.runs.steps) {
                    if (child.run) expect(child.shell, file).toBeDefined();
                    checkStep(child);
                }
            } else {
                const match = step.uses?.match(/^([^/]+\/[^/@]+)(?:\/[^@]+)?@(.+)$/);
                if (!match) return;
                const [, action, version] = match;
                if (versions.has(action)) expect(version, action).toBe(versions.get(action));
                versions.set(action, version);
            }
        }
        for (const workflow of Object.values(workflows)) for (const job of Object.values(workflow.jobs)) for (const step of job.steps || []) checkStep(step);
    });
    it('uses the same transfer contract for each builder', () => {
        for (const builder of Object.keys(builderRegistry)) {
            const build = workflows[`${builder}-build.yml`].jobs.run.steps;
            const quality = workflows[`${builder}-quality.yml`].jobs.run.steps;
            expect(build.some(step => step.with?.name === 'tmp-build')).toBe(true);
            expect(build.some(step => step.with?.name === 'build-metadata' && step.with?.['retention-days'] === 7)).toBe(true);
            expect(quality.some(step => step.with?.name === 'tmp-build')).toBe(true);
            expect(quality.some(step => step.with?.name === 'release-build-quality')).toBe(true);
            expect(build.some(step => step.run?.includes('build-metadata.json'))).toBe(true);
        }
        for (const file of ['docker-build.yml', 'helm-build.yml', 'publish.yml', 'finalize.yml']) {
            const serialized = JSON.stringify(workflows[file]);
            expect(serialized).not.toMatch(/project_type|tmp-(maven|npm)-build|\.builder\s*[!=]=/);
        }
    });
    it('keeps distribution preparation and release report collection shared', () => {
        for (const target of ['docker', 'helm']) {
            const steps = workflows[`${target}-build.yml`].jobs.run.steps;
            expect(steps.filter(step => step.uses === '$/ci/actions/prepare-distribution')).toHaveLength(1);
            expect(steps.find(step => step.uses === '$/ci/actions/prepare-distribution').with.target).toBe(target);
        }
        expect(workflows['publish.yml'].jobs.run.steps.filter(step => step.with?.pattern === 'release-*')).toHaveLength(1);
    });
    it('does not declare unused inputs in the builder and distribution jobs', () => {
        for (const name of ['maven-build', 'maven-quality', 'npm-build', 'npm-quality', 'docker-build', 'docker-quality', 'helm-build', 'helm-quality', 'publish']) {
            const workflow = workflows[`${name}.yml`];
            const jobs = JSON.stringify(workflow.jobs);
            for (const key of Object.keys(workflow.on.workflow_call.inputs || {})) {
                expect(jobs, `${name}: unused input ${key}`).toMatch(new RegExp(`inputs\\.${key}\\b`));
            }
        }
    });
    it('keeps AWS and Sonar optional and protects publishing branch families from cancellation', () => {
        for (const [, workflow] of ciEntryPoints) {
            const call = workflow.on.workflow_call;
            for (const key of ['SONAR_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) expect(call.secrets[key].required).toBe(false);
            for (const key of ['sonar_organization', 'sonar_project_key', 'ecr_url']) expect(call.inputs[key].required).toBe(false);
            expect(workflow.concurrency.group).toContain('github.run_id');
            for (const branch of ['main', 'develop', 'release']) {
                expect(workflow.concurrency['cancel-in-progress']).toContain(`github.ref_name != '${branch}'`);
                expect(workflow.concurrency['cancel-in-progress']).toContain(`!startsWith(github.ref_name, '${branch}/')`);
            }
        }
    });
    it('validates the example caller interfaces', () => {
        for (const project of ['patientmanager', 'webconsole']) for (const name of ['build.yml', 'release.yml']) {
            const example = parse(readFileSync(resolve(root, `examples/${project}/.github/workflows`, name), 'utf8'));
            for (const job of Object.values(example.jobs)) {
                const targetName = job.uses.split('/').at(-1).split('@')[0];
                const call = workflows[targetName].on.workflow_call;
                checkInterface(job.with, call.inputs, name);
                if (job.secrets !== 'inherit') checkInterface(job.secrets, call.secrets, name);
            }
        }
    });
});

// Exercise the actual publication condition for both builders with a small
// context matching the expressions used in these workflows. This is not a
// replacement for GitHub's expression engine or live workflow testing.
describe('Publication gate regression scenarios', () => {
    for (const [file, workflow] of ciEntryPoints) {
        it(`${file}: permits only successful required jobs and explicitly disabled distribution jobs`, async () => {
            const { runInNewContext } = await import('node:vm');
            const builder = workflow.jobs.initialize.with.builder;
            const expression = workflow.jobs.publish.if.trim().replace(/^\$\{\{\s*/, '').replace(/\s*\}\}$/, '');
            const required = ['initialize', `${builder}-build`, `${builder}-quality`, 'docker-build', 'docker-quality', 'helm-build', 'helm-quality'];
            const evaluate = (overrides = {}, flags = {}, cancelled = false) => {
                const needs = Object.fromEntries(required.map(name => [name, { result: overrides[name] || 'success' }]));
                // The GitHub expression uses dashed identifiers after needs.
                const code = expression.replace(/needs\.([a-z]+-[a-z]+)/g, "needs['$1']");
                needs.initialize.outputs = { docker_enabled: 'true', helm_enabled: 'true', publish_enabled: 'true', ...flags };
                return runInNewContext(code, { needs, cancelled: () => cancelled }, { timeout: 100 });
            };
            expect(evaluate()).toBe(true);
            for (const name of required) {
                expect(evaluate({ [name]: 'failure' })).toBe(false);
                expect(evaluate({ [name]: 'cancelled' })).toBe(false);
                expect(evaluate({ [name]: 'skipped' })).toBe(false);
            }
            expect(evaluate({ 'docker-build': 'skipped', 'docker-quality': 'skipped' }, { docker_enabled: 'false' })).toBe(true);
            expect(evaluate({ 'helm-build': 'skipped', 'helm-quality': 'skipped' }, { helm_enabled: 'false' })).toBe(true);
            expect(evaluate({}, { publish_enabled: 'false' })).toBe(false);
            expect(evaluate({}, { publish_enabled: 'false', evidence_enabled: 'true' })).toBe(true);
            expect(evaluate({ [`${builder}-build`]: 'failure' }, { publish_enabled: 'false', evidence_enabled: 'true' })).toBe(false);
            expect(evaluate({}, {}, true)).toBe(false);
        });
    }
});

it('does not publish registries or GitHub releases for evidence-only branches', () => {
    const steps = workflows['publish.yml'].jobs.run.steps;
    for (const name of ['tmp-docker-images', 'tmp-helm-charts']) {
        expect(steps.find(step => step.with?.name === name).if).toContain("inputs.publish_enabled == 'true'");
    }
    expect(steps.find(step => step.id === 'registry').if).toContain("inputs.publish_enabled == 'true'");
    expect(steps.find(step => step.id === 'github_release').if).toContain("inputs.release_enabled == 'true'");
    expect(steps.find(step => step.id === 'evidence').if).toBe("${{ inputs.evidence_enabled == 'true' }}");
});

it('transfers the Maven SBOM before generating the existing build checksum manifest', () => {
    const build = workflows['maven-build.yml'].jobs.run.steps;
    const validate = build.findIndex(step => step.name.includes('Validate and transfer Maven SBOM'));
    const install = build.findIndex(step => step.name.includes('Maven install'));
    const checksums = build.findIndex(step => step.name.includes('Generate transfer checksums'));
    expect(validate).toBeGreaterThan(install);
    expect(validate).toBeLessThan(checksums);
    expect(build[validate].run).toContain('target/bom.json "$RUNNER_TEMP/build/maven-bom.json"');
    expect(build[validate].if).toBe("${{ fromJSON(inputs.config).security.trivy.build.enabled }}");
    const quality = workflows['maven-quality.yml'].jobs.run.steps;
    expect(quality.find(step => step.id === 'dependency_scan').run).toContain('build-scan');
    expect(workflows['npm-quality.yml'].jobs.run.steps.find(step => step.id === 'dependency_scan').run).toContain('build-scan');
    expect(quality.findIndex(step => step.name.includes('Verify transfer checksums'))).toBeLessThan(quality.findIndex(step => step.id === 'dependency_scan'));
});

it('uses SBOM-only scans while preserving Docker publication artifacts', () => {
    const npm = workflows['npm-quality.yml'].jobs.run.steps;
    expect(npm.find(step => step.id === 'dependency_scan').run).toContain('build-scan');
    expect(npm.find(step => step.id === 'dependency_scan').if).toContain("steps.npm_sbom.outcome == 'success'");
    expect(npm.find(step => step.id === 'npm_sbom').if).toContain('security.trivy.build.enabled');
    expect(npm.find(step => step.with?.name === 'build-trivy-comparison')).toBeUndefined();
    const docker = workflows['docker-quality.yml'].jobs.run.steps;
    expect(docker.find(step => step.id === 'security_scan').run).toContain('docker-scan');
    expect(docker.find(step => step.with?.name === 'docker-trivy-comparison')).toBeUndefined();
    expect(docker.find(step => step.name.includes('Generate Docker SBOM')).run).toContain('docker-sbom');
    expect(docker.findIndex(step => step.id === 'trivy_setup')).toBeLessThan(docker.findIndex(step => step.name.includes('Generate Docker SBOM')));
    expect(docker.findIndex(step => step.name.includes('Generate Docker SBOM'))).toBeLessThan(docker.findIndex(step => step.id === 'security_scan'));
    expect(docker.find(step => step.with?.name === 'release-docker-quality').with.path).toBe('${{ runner.temp }}/ci-reports');
    expect(workflows['publish.yml'].jobs.run.steps.find(step => step.with?.name === 'release-docker-quality').if).toContain('security.trivy.docker.enabled');
});

it('validates the framework independently of the consumer CI graph', () => {
    const workflow = workflows['tests.yml'];
    const steps = workflow.jobs.test.steps;
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.on.workflow_dispatch).toBeDefined();
    expect(steps.find(step => step.id === 'npm_install').run).not.toContain('npm install');
    expect(steps.find(step => step.id === 'npm_install').run).toContain('npm ci --prefix ci');
    expect(steps.find(step => step.id === 'trivy_setup').uses).toBe('./ci/actions/setup-trivy');
    expect(steps.find(step => step.id === 'trivy').env.CI_TRIVY_SEVERITY).toContain('HIGH,CRITICAL');
    expect(steps.find(step => step.id === 'sonar_scan').if).toContain("vars.CI_SONAR_ENABLED == 'true'");
    expect(steps.find(step => step.id === 'sonar_scan').if).toContain("github.actor != 'dependabot[bot]'");
    expect(steps.find(step => step.id === 'sonar_scan').if).toContain('head.repo.full_name == github.repository');
    expect(steps.find(step => step.with?.name === 'framework-quality').if).toContain('!cancelled()');
    for (const file of ['initialize.yml', 'java-microservice-release-default.yml']) {
        expect(JSON.stringify(workflows[file])).not.toContain('npm install --prefix');
    }
});

it('verifies evidence before it is uploaded or attached to the GitHub release', () => {
    const steps = workflows['publish.yml'].jobs.run.steps;
    const generation = steps.findIndex(step => step.id === 'evidence');
    const verification = steps.findIndex(step => step.run?.includes('release-evidence.py" --verify'));
    const upload = steps.findIndex(step => step.with?.name?.startsWith('ci-evidence-'));
    const release = steps.findIndex(step => step.id === 'github_release');
    expect(generation).toBeLessThan(verification);
    expect(verification).toBeLessThan(upload);
    expect(upload).toBeLessThan(release);
    expect(steps[verification]['continue-on-error']).toBeUndefined();
});
