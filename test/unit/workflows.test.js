import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
import { jobLabel } from '../../ci/src/slack.js';

// Reuse the production YAML parser rather than introducing another dependency.
const require = createRequire(new URL('../../ci/package.json', import.meta.url));
const { parse } = require('yaml');
const root = fileURLToPath(new URL('../..', import.meta.url));
const directory = resolve(root, '.github/workflows');
const workflows = Object.fromEntries(readdirSync(directory).filter(name => /\.ya?ml$/.test(name)).map(name => [name, parse(readFileSync(resolve(directory, name), 'utf8'), { uniqueKeys: true })]));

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
        const jobs = workflows['java-microservice-ci-default.yml'].jobs;
        expect(Object.keys(jobs)).toHaveLength(9);
        expect(jobs['docker-build'].needs).toContain('maven-quality');
        expect(jobs['helm-build'].needs).toContain('maven-quality');
        expect(jobs['docker-quality'].needs).toContain('docker-build');
        expect(jobs['helm-quality'].needs).toContain('helm-build');
        expect(jobs.publish.needs).toContain('docker-quality');
        expect(jobs.publish.needs).toContain('helm-quality');
        for (const [id, job] of Object.entries(jobs)) expect(job.name).toBe(jobLabel(id));
    });
    it('validates the example caller interfaces', () => {
        for (const name of ['build.yml', 'release.yml']) {
            const example = parse(readFileSync(resolve(root, 'examples/patientmanager/.github/workflows', name), 'utf8'));
            for (const job of Object.values(example.jobs)) {
                const targetName = job.uses.split('/').at(-1).split('@')[0];
                const call = workflows[targetName].on.workflow_call;
                checkInterface(job.with, call.inputs, name);
                if (job.secrets !== 'inherit') checkInterface(job.secrets, call.secrets, name);
            }
        }
    });
});
